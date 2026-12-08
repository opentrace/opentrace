# Copyright 2026 OpenTrace Contributors
#
# Licensed under the Apache License, Version 2.0 (the "License");
# you may not use this file except in compliance with the License.
# You may obtain a copy of the License at
#
#     http://www.apache.org/licenses/LICENSE-2.0
#
# Unless required by applicable law or agreed to in writing, software
# distributed under the License is distributed on an "AS IS" BASIS,
# WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
# See the License for the specific language governing permissions and
# limitations under the License.

"""LadybugDB-backed graph store.

Same schema, same Cypher queries, interoperable databases.
"""

from __future__ import annotations

import json
import logging
from collections import deque
from typing import Any

import ladybug

from opentrace_agent.gen.schema_gen import NODE_TYPE_INDEX_METADATA

logger = logging.getLogger(__name__)


class FTSUnavailableError(RuntimeError):
    """The LadybugDB FTS extension isn't loaded, so ranked search can't run."""

    def __init__(self, reason: str) -> None:
        super().__init__(
            f"Full-text search is unavailable: the LadybugDB FTS extension could not be "
            f"installed (LadybugDB {_ladybug_version()}): {reason}"
        )
        self.reason = reason


def _ladybug_version() -> str:
    return str(getattr(ladybug, "__version__", "unknown"))


_CREATE_FTS_INDEX = "CALL CREATE_FTS_INDEX('Node', 'node_fts', ['search_text'], stemmer := 'porter')"

# Which LadybugDB string hash the FTS index was built with, recorded in the
# StoreInfo table. LadybugDB 0.21 changed it without changing the on-disk
# storage version (upstream issue #1092), so an index built by real-ladybug
# <= 0.15 opens fine but fails on any non-ASCII term: queries error with
# "stale string primary-key hash index entry", and so do the deletes a
# re-index runs. The first writable open without this marker rebuilds the
# index from the stored search_text — no re-index needed. Bump the value if
# a future engine upgrade needs another rebuild.
_FTS_GENERATION_KEY = "fts_index_generation"
_FTS_GENERATION = "lbug-0.21-string-hash"


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


def build_search_text(name: str, node_type: str, properties: dict[str, Any]) -> str:
    """Combine name, type, the node's gloss, and path into searchable text.

    The gloss lives under different property names across node types —
    ``summary`` and ``one_line_summary`` (KnowledgeDoc/Vault, code
    augmentations), ``description`` (legacy nodes written by other
    producers). We index all of them so every node is findable by its
    content, not just its name: without this, a topic query only matches the
    name token and a document whose filename says nothing about its subject
    never surfaces against code symbols that match by exact name. Duplicates
    across keys are harmless — FTS dedupes term frequency's effect via BM25
    saturation.
    """
    parts = [name, node_type]
    for key in ("summary", "one_line_summary", "description"):
        if val := properties.get(key):
            parts.append(str(val))
    if path := properties.get("path"):
        parts.append(str(path))
    return " ".join(parts)


def matches_filters(properties: dict[str, Any], filters: dict[str, Any]) -> bool:
    """Check if a node's properties match all filter conditions.

    Filter values containing ``*`` are treated as wildcard patterns
    (``*foo*`` substring, ``foo*`` prefix, ``*foo`` suffix). All other
    values match by ``str()`` equality.
    """
    import re

    for k, v in filters.items():
        prop = properties.get(k)
        if prop is None:
            return False
        v_str = str(v)
        if "*" in v_str:
            # Convert wildcard to regex: escape, then unescape stars to .*
            pattern = "^" + re.escape(v_str).replace(r"\*", ".*") + "$"
            if not re.match(pattern, str(prop)):
                return False
        elif str(prop) != v_str:
            return False
    return True


def _marshal_props(properties: dict[str, Any] | None) -> str:
    if not properties:
        return "{}"
    return json.dumps(properties)


def _unmarshal_props(s: str) -> dict[str, Any] | None:
    if not s or s == "{}":
        return None
    try:
        return json.loads(s)
    except json.JSONDecodeError:
        pass
    # LadybugDB auto-converts JSON strings into its internal MAP literal
    # format on read: {key: value, key2: value2} (no quotes).
    # Parse this format back into a Python dict.
    return _parse_ladybug_map(s)


def _parse_ladybug_map(s: str) -> dict[str, Any] | None:
    """Parse LadybugDB's ``{key: value, key2: value2}`` map literal format."""
    s = s.strip()
    if not s.startswith("{") or not s.endswith("}"):
        return None
    inner = s[1:-1].strip()
    if not inner:
        return None
    result: dict[str, Any] = {}
    for pair in _split_top_level(inner):
        pair = pair.strip()
        if ": " not in pair:
            continue
        key, _, value = pair.partition(": ")
        result[key.strip()] = _coerce_value(value.strip())
    return result or None


def _split_top_level(s: str) -> list[str]:
    """Split on commas that are not inside braces or brackets."""
    parts: list[str] = []
    depth = 0
    start = 0
    for i, ch in enumerate(s):
        if ch in ("{", "[", "("):
            depth += 1
        elif ch in ("}", "]", ")"):
            depth -= 1
        elif ch == "," and depth == 0:
            parts.append(s[start:i])
            start = i + 1
    parts.append(s[start:])
    return parts


def _coerce_value(v: str) -> Any:
    """Best-effort type coercion for LadybugDB map literal values."""
    if v == "True":
        return True
    if v == "False":
        return False
    if v == "None" or v == "null":
        return None
    try:
        return int(v)
    except ValueError:
        pass
    try:
        return float(v)
    except ValueError:
        pass
    return v


def _parse_props(raw: Any) -> dict[str, Any] | None:
    """Parse a properties value that may be a dict, dict-like, or a JSON string."""
    if isinstance(raw, dict):
        return raw or None
    # LadybugDB C++ bindings can return dict-like objects that aren't plain dicts.
    if hasattr(raw, "keys"):
        d = dict(raw)
        return d or None
    return _unmarshal_props(str(raw) if raw else "")


# ---------------------------------------------------------------------------
# GraphStore
# ---------------------------------------------------------------------------


class GraphStore:
    """Embedded graph store backed by LadybugDB.

    Schema::

        Node(id PK, type, name, properties, search_text)
        RELATES(FROM Node TO Node, id STRING, type STRING, properties STRING)
        FTS index ``node_fts`` on ``search_text`` with Porter stemmer
    """

    def __init__(self, db_path: str, *, read_only: bool = False) -> None:
        self.db_path = db_path
        self.read_only = read_only
        self._db = ladybug.Database(db_path, read_only=read_only)
        self._conn = ladybug.Connection(self._db)
        # In-memory mirrors of Node.id / RELATES.id, lazily loaded by the
        # first bulk import (two full scans, once) and maintained by every
        # write path afterwards. They replace three per-batch queries in
        # _import_batch_via_copy — most importantly the rel-id DELETE, which
        # full-scanned the growing rel table for every batch (~900 × ~90k
        # no-op rows on a fresh Grafana-scale index).
        #
        # Memory: ~100k node ids + ~180k rel ids on a Grafana-scale index is
        # tens of MB of Python strings — acceptable for an indexing process.
        #
        # Invariants (assumes this instance is the only writer — the pipeline
        # writes single-threaded, see store CLAUDE.md):
        #   * _node_ids, when not None, is EXACTLY the set of node ids in the
        #     DB. A false positive would silently drop a node during
        #     cross-batch dedup; a false negative merely costs a COPY failure
        #     + MERGE-fallback retry.
        #   * _rel_ids, when not None, is a SUPERSET of the rel ids in the
        #     DB. Extra ids only cost a no-op DELETE; a missing id would skip
        #     a load-bearing DELETE and duplicate edges on re-import.
        # Write paths that can't cheaply uphold these (delete_repo, a
        # rolled-back MERGE-fallback transaction) invalidate the mirror
        # instead; it reloads on the next bulk import.
        self._node_ids: set[str] | None = None
        self._rel_ids: set[str] | None = None
        # One-shot latch for the pre-rename cluster-property warning; see
        # _warn_if_only_legacy_clusters.
        self._warned_legacy_clusters = False
        # Why the FTS extension failed to load, or None when it loaded. Set by
        # _load_extensions; read via fts_available.
        self.fts_error: str | None = None
        self._load_extensions()
        if read_only:
            self._warn_if_fts_index_stale()
        else:
            self._ensure_schema()

    # -- schema ----------------------------------------------------------

    def _load_extensions(self) -> None:
        """Load the FTS extension, installing it on first use.

        LadybugDB ships FTS as a separately downloaded extension, cached under
        ``~/.lbdb/extension/<version>/``. ``LOAD`` is tried first: it is
        idempotent and works offline once the extension is cached. Only on a
        miss do we ``INSTALL`` (a download from extension.ladybugdb.com) and
        load again.

        A failure is NOT fatal — the store still works and search degrades to
        substring matching on names — but it must be loud: the extension host
        keeps only the most recent LadybugDB releases, so a fresh install of a
        pinned older release silently lost ranked search before this warned.
        """
        try:
            self._conn.execute("LOAD EXTENSION FTS")
            return
        except RuntimeError:
            pass  # not installed yet — fall through to INSTALL
        try:
            self._conn.execute("INSTALL FTS")
            self._conn.execute("LOAD EXTENSION FTS")
        except RuntimeError as exc:
            self.fts_error = str(exc).strip()
            logger.warning(
                "Full-text search is unavailable: the LadybugDB FTS extension could not be "
                "installed (LadybugDB %s): %s. Search falls back to substring matching on "
                "node names.",
                _ladybug_version(),
                self.fts_error,
            )

    @property
    def fts_available(self) -> bool:
        """Whether the FTS extension loaded, i.e. ranked search can run."""
        return self.fts_error is None

    def _ensure_schema(self) -> None:
        stmts = [
            "CREATE NODE TABLE IF NOT EXISTS Node(id STRING PRIMARY KEY, type STRING, name STRING, properties STRING)",
            "CREATE REL TABLE IF NOT EXISTS RELATES(FROM Node TO Node, id STRING, type STRING, properties STRING)",
        ]
        for stmt in stmts:
            self._conn.execute(stmt)

        # Add search_text column (ALTER not idempotent — ignore if exists).
        try:
            self._conn.execute("ALTER TABLE Node ADD search_text STRING DEFAULT ''")
        except RuntimeError:
            pass  # column already exists

        self._conn.execute("CREATE NODE TABLE IF NOT EXISTS StoreInfo(key STRING PRIMARY KEY, value STRING)")

        # FTS index. Without the extension the CALL can't bind; it is created
        # on the first writable open that has it.
        if not self.fts_available:
            return
        if self._store_info(_FTS_GENERATION_KEY) == _FTS_GENERATION:
            try:
                self._conn.execute(_CREATE_FTS_INDEX)
            except RuntimeError as exc:
                # CREATE is not idempotent; only "already exists" is expected here.
                if "already exists" not in str(exc):
                    raise
            return
        # No marker: a fresh DB, or one whose FTS index an older LadybugDB
        # built. Rebuild it once — see _FTS_GENERATION.
        try:
            self._conn.execute("CALL DROP_FTS_INDEX('Node', 'node_fts')")
            logger.info(
                "Rebuilding the full-text index once for LadybugDB %s (it was built by an older release).",
                _ladybug_version(),
            )
        except RuntimeError as exc:
            # A fresh DB has no index yet ("Table Node doesn't have an index with
            # name node_fts"). Anything else is a real failure: surface it here
            # rather than as a misleading "already exists" from the CREATE below.
            if "doesn't have an index" not in str(exc):
                raise
        self._conn.execute(_CREATE_FTS_INDEX)
        self._conn.execute(
            "MERGE (i:StoreInfo {key: $key}) SET i.value = $value",
            parameters={"key": _FTS_GENERATION_KEY, "value": _FTS_GENERATION},
        )

    def _store_info(self, key: str) -> str | None:
        """Read a ``StoreInfo`` value; None when unset or the table is absent."""
        try:
            result = self._conn.execute(
                "MATCH (i:StoreInfo {key: $key}) RETURN i.value",
                parameters={"key": key},
            )
        except RuntimeError:
            return None  # table doesn't exist: a DB no writable open has migrated yet
        return str(result.get_next()[0]) if result.has_next() else None

    def _warn_if_fts_index_stale(self) -> None:
        """On a read-only open, say so if the FTS index predates the rebuild.

        A read-only handle can't rebuild it; until a writable open (any
        ``opentraceai index``) does, queries for non-ASCII terms fail.
        """
        if self.fts_available and self._store_info(_FTS_GENERATION_KEY) != _FTS_GENERATION:
            logger.warning(
                "The full-text index in %s was built by an older LadybugDB release; searches for "
                "non-ASCII terms will fail until it is rebuilt. Run `opentraceai index` once to "
                "rebuild it.",
                self.db_path,
            )

    # -- id mirror ---------------------------------------------------------

    def _ensure_id_mirror(self) -> None:
        """Load the node/rel id mirrors from the DB if not yet initialized.

        Two full scans, run once per store instance (or again after an
        invalidation). On a fresh DB both scans are empty and effectively
        free; on re-index/re-import they replace hundreds of per-batch scans.
        """
        if self._node_ids is None:
            ids: set[str] = set()
            res = self._conn.execute("MATCH (n:Node) RETURN n.id")
            while res.has_next():
                ids.add(str(res.get_next()[0]))
            self._node_ids = ids
        if self._rel_ids is None:
            rids: set[str] = set()
            res = self._conn.execute("MATCH ()-[r:RELATES]->() RETURN r.id")
            while res.has_next():
                rids.add(str(res.get_next()[0]))
            self._rel_ids = rids

    # -- write -----------------------------------------------------------

    def add_node(
        self,
        id: str,
        node_type: str,
        name: str,
        properties: dict[str, Any] | None = None,
    ) -> None:
        """Insert or update a single node (MERGE)."""
        props_json = _marshal_props(properties)
        search_text = build_search_text(name, node_type, properties or {})
        self._conn.execute(
            "MERGE (n:Node {id: $id}) "
            "SET n.type = $type, n.name = $name, "
            "n.properties = $props, n.search_text = $search_text",
            parameters={
                "id": id,
                "type": node_type,
                "name": name,
                "props": props_json,
                "search_text": search_text,
            },
        )
        if self._node_ids is not None:
            self._node_ids.add(id)

    def add_relationship(
        self,
        id: str,
        rel_type: str,
        source_id: str,
        target_id: str,
        properties: dict[str, Any] | None = None,
    ) -> None:
        """Create a directed relationship between two existing nodes."""
        props_json = _marshal_props(properties)
        self._conn.execute(
            "MATCH (a:Node {id: $src}), (b:Node {id: $tgt}) "
            "CREATE (a)-[:RELATES {id: $id, type: $type, properties: $props}]->(b)",
            parameters={
                "src": source_id,
                "tgt": target_id,
                "id": id,
                "type": rel_type,
                "props": props_json,
            },
        )
        # Superset semantics: record the id even though the CREATE silently
        # no-ops when an endpoint is missing — extra ids are harmless.
        if self._rel_ids is not None:
            self._rel_ids.add(id)

    def merge_relationship(
        self,
        id: str,
        rel_type: str,
        source_id: str,
        target_id: str,
        properties: dict[str, Any] | None = None,
    ) -> None:
        """Create or update a relationship, matched by ID.

        Unlike :meth:`add_relationship`, this deletes any existing relationship
        with the same ``id`` before creating the new one, making it safe for
        idempotent imports.
        """
        # LadybugDB REL tables don't support MERGE, so delete-then-create.
        try:
            self._conn.execute(
                "MATCH (a:Node)-[r:RELATES {id: $id}]->(b:Node) DELETE r",
                parameters={"id": id},
            )
        except Exception:
            pass  # relationship didn't exist
        self.add_relationship(id, rel_type, source_id, target_id, properties)

    def delete_node(self, node_id: str) -> bool:
        """Delete a node and any edges touching it (DETACH DELETE).

        Returns ``True`` when a node existed and was removed, ``False`` when
        no such node was present.
        """
        if self.get_node(node_id) is None:
            return False
        # Detach incoming and outgoing edges first — LadybugDB DETACH DELETE
        # support varies, so we delete edges by RELATES match then the node.
        # A node with no edges in one direction is the common case, so a failure
        # here is not fatal — but it can also be a real DB error (closed
        # connection, transaction conflict), in which case the `DELETE n` below
        # fails too and raises a misleading node-level error. Log the original
        # so the actual cause is recoverable from the debug stream.
        try:
            self._conn.execute(
                "MATCH (a:Node {id: $id})-[r:RELATES]->(:Node) DELETE r",
                parameters={"id": node_id},
            )
        except Exception:
            logger.debug("delete_node: outgoing edge delete failed for %s", node_id, exc_info=True)
        try:
            self._conn.execute(
                "MATCH (:Node)-[r:RELATES]->(b:Node {id: $id}) DELETE r",
                parameters={"id": node_id},
            )
        except Exception:
            logger.debug("delete_node: incoming edge delete failed for %s", node_id, exc_info=True)
        self._conn.execute(
            "MATCH (n:Node {id: $id}) DELETE n",
            parameters={"id": node_id},
        )
        return True

    def import_batch(
        self,
        nodes: list[dict[str, Any]],
        relationships: list[dict[str, Any]],
    ) -> dict[str, int]:
        """Bulk import nodes then relationships.

        Accepts the same dict format used by the pipeline stages:
          - node: ``{id, type, name, properties}``
          - rel:  ``{id, type, source_id, target_id, properties}``

        Fast path: stream the batch through a temp CSV file and let
        LadybugDB's ``COPY FROM`` do a true bulk insert — much faster
        than per-row Cypher CREATE statements (Fix #16). Falls back
        to per-row MERGE for the batch on any failure (e.g. a primary
        key collision from a duplicate id within the batch).
        """
        if not nodes and not relationships:
            return {"nodes_created": 0, "relationships_created": 0, "errors": 0}

        try:
            return self._import_batch_via_copy(nodes, relationships)
        except Exception as exc:
            logger.warning(
                "Bulk COPY import failed (%s); falling back to per-row MERGE",
                exc,
                exc_info=False,
            )
            return self._import_batch_via_merge(nodes, relationships)

    def _import_batch_via_copy(
        self,
        nodes: list[dict[str, Any]],
        relationships: list[dict[str, Any]],
    ) -> dict[str, int]:
        """Fast-path: COPY FROM a temp CSV for both tables. Order matters:
        nodes first (so rel FROM/TO refs resolve), rels second.

        Pre-flight hygiene before each COPY (Fix #16). LadybugDB's
        COPY is strict and any of these would otherwise roll the
        whole batch back (and leave the underlying transaction in a
        state where subsequent ops can crash the process):

          * **In-batch dedup** — pipeline can emit the same node id
            twice within one batch.
          * **Cross-batch dedup** — check existing ids (in-memory id
            mirror, with a query fallback) and drop them from this
            batch so we don't violate the PK constraint on rows that
            landed in a previous flush. Mirrors the MERGE upsert
            semantics for the typical "no-op on re-emit" case; updates
            to an existing node's name/properties are dropped, which
            matches the indexer's intent (it emits the same id with
            the same data).
          * **Rel FK filter** — drop rels whose FROM/TO nodes aren't
            yet in the DB. They'll come back on the next batch once
            their nodes have landed.
          * **PARALLEL=FALSE** — LadybugDB's parallel CSV reader can't
            handle quoted newlines (which our Python type-signature
            names regularly contain), so we force single-threaded
            reads. Any row that still trips up raises, which import_batch
            catches and routes to the MERGE fallback (no data loss).
        """
        import csv as _csv
        import os as _os
        import tempfile as _tempfile

        copy_opts = "(PARALLEL=FALSE)"
        nodes_ok = 0
        rels_ok = 0

        # Load the id mirrors once; afterwards existence checks are set
        # lookups instead of per-batch queries/scans.
        self._ensure_id_mirror()

        with _tempfile.TemporaryDirectory(prefix="opentrace-copy-") as tmpdir:
            if nodes:
                # In-batch dedup by id, keep last.
                seen: dict[str, dict[str, Any]] = {}
                for n in nodes:
                    seen[n["id"]] = n

                # Cross-batch dedup: drop ids already in the DB.
                candidate_ids = list(seen.keys())
                existing_node_ids: set[str] = set()
                if candidate_ids:
                    if self._node_ids is not None:
                        existing_node_ids = self._node_ids.intersection(candidate_ids)
                    else:
                        # Query fallback — mirror unavailable.
                        res = self._conn.execute(
                            "MATCH (n:Node) WHERE n.id IN $ids RETURN n.id",
                            parameters={"ids": candidate_ids},
                        )
                        while res.has_next():
                            existing_node_ids.add(str(res.get_next()[0]))

                deduped = [n for nid, n in seen.items() if nid not in existing_node_ids]

                if deduped:
                    csv_path = _os.path.join(tmpdir, "nodes.csv")
                    with open(csv_path, "w", newline="", encoding="utf-8") as fh:
                        writer = _csv.writer(fh)
                        for n in deduped:
                            nid = n["id"]
                            ntype = n["type"]
                            nname = n["name"]
                            props = n.get("properties")
                            props_json = _marshal_props(props)
                            search_text = build_search_text(nname, ntype, props or {})
                            writer.writerow([nid, ntype, nname, props_json, search_text])
                    # Column order matches the schema declaration:
                    # id, type, name, properties, search_text.
                    self._conn.execute(f"COPY Node FROM '{csv_path}' {copy_opts}")
                    # Mirror update strictly after the COPY succeeded — the
                    # node mirror must never contain an id that isn't in the
                    # DB (see __init__ invariants).
                    if self._node_ids is not None:
                        self._node_ids.update(n["id"] for n in deduped)
                nodes_ok = len(deduped)

            if relationships:
                # Pre-filter rels whose endpoints aren't in the DB.
                referenced: set[str] = set()
                for r in relationships:
                    referenced.add(r["source_id"])
                    referenced.add(r["target_id"])
                existing: set[str] = set()
                if referenced:
                    if self._node_ids is not None:
                        existing = self._node_ids.intersection(referenced)
                    else:
                        # Query fallback — mirror unavailable.
                        res = self._conn.execute(
                            "MATCH (n:Node) WHERE n.id IN $ids RETURN n.id",
                            parameters={"ids": list(referenced)},
                        )
                        while res.has_next():
                            existing.add(str(res.get_next()[0]))

                # In-batch dedup by id, keep last (matches node dedup above).
                rel_seen: dict[str, dict[str, Any]] = {}
                for r in relationships:
                    rel_seen[r["id"]] = r

                # Preserve merge-path idempotency: RELATES.id is not unique, so
                # COPY would append duplicate logical edges on re-import. Delete
                # any existing rels carrying these ids first, then re-insert.
                # The DELETE full-scans the rel table, so only run it when some
                # of the batch's ids can actually exist (per the mirror) —
                # restricting the id list is behaviour-neutral because deleting
                # a non-existent id is a no-op. On a fresh index this skips the
                # DELETE entirely for every batch.
                rel_ids = list(rel_seen.keys())
                if rel_ids:
                    if self._rel_ids is not None:
                        ids_to_delete = [rid for rid in rel_ids if rid in self._rel_ids]
                    else:
                        ids_to_delete = rel_ids
                    if ids_to_delete:
                        self._conn.execute(
                            "MATCH ()-[r:RELATES]->() WHERE r.id IN $ids DELETE r",
                            parameters={"ids": ids_to_delete},
                        )
                    # Pre-add the batch's rel ids (superset semantics): if the
                    # COPY below fails midway, extra mirror ids only cost a
                    # future no-op DELETE, whereas adding after the COPY could
                    # miss ids on a partial failure.
                    if self._rel_ids is not None:
                        self._rel_ids.update(rel_ids)

                clean_rels = [r for r in rel_seen.values() if r["source_id"] in existing and r["target_id"] in existing]
                if clean_rels:
                    csv_path = _os.path.join(tmpdir, "rels.csv")
                    with open(csv_path, "w", newline="", encoding="utf-8") as fh:
                        writer = _csv.writer(fh)
                        for r in clean_rels:
                            writer.writerow(
                                [
                                    r["source_id"],
                                    r["target_id"],
                                    r["id"],
                                    r["type"],
                                    _marshal_props(r.get("properties")),
                                ]
                            )
                    # REL TABLE COPY columns: FROM_id, TO_id, then the rel
                    # column values in declaration order (id, type, properties).
                    self._conn.execute(f"COPY RELATES FROM '{csv_path}' {copy_opts}")
                rels_ok = len(clean_rels)

        return {
            "nodes_created": nodes_ok,
            "relationships_created": rels_ok,
            "errors": 0,
        }

    def _import_batch_via_merge(
        self,
        nodes: list[dict[str, Any]],
        relationships: list[dict[str, Any]],
    ) -> dict[str, int]:
        """Slow-path fallback used when COPY FROM raises. Mirrors the
        original per-row MERGE behaviour: each node and rel goes through
        a Cypher MERGE so re-runs are idempotent."""
        nodes_ok = 0
        rels_ok = 0
        errors = 0

        self._conn.execute("BEGIN TRANSACTION")
        try:
            for n in nodes:
                try:
                    self.add_node(
                        id=n["id"],
                        node_type=n["type"],
                        name=n["name"],
                        properties=n.get("properties"),
                    )
                    nodes_ok += 1
                except Exception:
                    logger.warning("Failed to import node %s", n.get("id"), exc_info=True)
                    errors += 1
            self._conn.execute("COMMIT")
        except Exception:
            logger.warning("Node transaction failed, rolling back", exc_info=True)
            try:
                self._conn.execute("ROLLBACK")
            except Exception:
                pass
            # add_node updated the node mirror inside the rolled-back
            # transaction, so it may now claim ids the DB doesn't have —
            # invalidate and let the next bulk import reload it.
            self._node_ids = None
            nodes_ok, errors = self._import_nodes_individually(nodes)

        self._conn.execute("BEGIN TRANSACTION")
        try:
            for r in relationships:
                try:
                    self.merge_relationship(
                        id=r["id"],
                        rel_type=r["type"],
                        source_id=r["source_id"],
                        target_id=r["target_id"],
                        properties=r.get("properties"),
                    )
                    rels_ok += 1
                except Exception:
                    logger.warning("Failed to import rel %s", r.get("id"), exc_info=True)
                    errors += 1
            self._conn.execute("COMMIT")
        except Exception:
            logger.warning("Rel transaction failed, rolling back", exc_info=True)
            try:
                self._conn.execute("ROLLBACK")
            except Exception:
                pass
            # The rolled-back transaction only removed/created rel rows; the
            # rel mirror stays a superset either way, but reset it anyway —
            # a reload is cheap on this already-exceptional path.
            self._rel_ids = None
            rels_count, rel_errors = self._import_rels_individually(relationships)
            rels_ok = rels_count
            errors += rel_errors

        return {
            "nodes_created": nodes_ok,
            "relationships_created": rels_ok,
            "errors": errors,
        }

    def _import_nodes_individually(self, nodes: list[dict[str, Any]]) -> tuple[int, int]:
        """Fallback: import nodes one at a time with auto-commit."""
        ok = 0
        errs = 0
        for n in nodes:
            try:
                self.add_node(
                    id=n["id"],
                    node_type=n["type"],
                    name=n["name"],
                    properties=n.get("properties"),
                )
                ok += 1
            except Exception:
                logger.warning("Failed to import node %s", n.get("id"), exc_info=True)
                errs += 1
        return ok, errs

    def _import_rels_individually(self, relationships: list[dict[str, Any]]) -> tuple[int, int]:
        """Fallback: import relationships one at a time with auto-commit."""
        ok = 0
        errs = 0
        for r in relationships:
            try:
                self.merge_relationship(
                    id=r["id"],
                    rel_type=r["type"],
                    source_id=r["source_id"],
                    target_id=r["target_id"],
                    properties=r.get("properties"),
                )
                ok += 1
            except Exception:
                logger.warning("Failed to import rel %s", r.get("id"), exc_info=True)
                errs += 1
        return ok, errs

    # -- fast relationship import (avoids the O(E^2) per-rel delete scan) -------
    #
    # ``merge_relationship`` deletes-then-creates by scanning the (unindexed)
    # ``RELATES.id`` for every edge — O(E) per rel, O(E^2) for a full save. The
    # pipeline's saving path instead learns which ids already exist *once*
    # (``existing_relationship_ids``), creates brand-new edges directly (no
    # scan), and batch-deletes only the ids it needs to replace
    # (``delete_relationships_by_ids``) before recreating them.

    _DELETE_CHUNK = 1000

    def existing_relationship_ids(self) -> set[str]:
        """Return the id of every relationship currently in the graph (one scan)."""
        result = self._conn.execute("MATCH ()-[r:RELATES]->() RETURN r.id")
        ids: set[str] = set()
        while result.has_next():
            ids.add(str(result.get_next()[0]))
        return ids

    def delete_relationships_by_ids(self, ids: list[str]) -> None:
        """Delete relationships whose id is in *ids*, in chunked ``IN`` queries.

        One full-relationship scan per chunk instead of one per id.
        """
        for start in range(0, len(ids), self._DELETE_CHUNK):
            chunk = ids[start : start + self._DELETE_CHUNK]
            self._conn.execute(
                "MATCH ()-[r:RELATES]->() WHERE r.id IN $ids DELETE r",
                parameters={"ids": chunk},
            )

    def create_relationships(self, relationships: list[dict[str, Any]]) -> dict[str, int]:
        """Bulk ``CREATE`` relationships in one transaction (no per-rel scan).

        Callers must guarantee the ids don't already exist in the DB (delete
        first if replacing) — this never deletes. Mirrors :meth:`import_batch`'s
        transaction + individual-fallback shape.

        De-dupes the input by id (last wins) before creating: the resolver can
        emit the same edge id from multiple call sites within one run (e.g. a
        variable derived from the same target via two paths), and a plain
        ``CREATE`` would otherwise produce parallel duplicate edges. This
        matches the old per-edge delete-then-create idempotency.
        """
        if not relationships:
            return {"relationships_created": 0, "errors": 0}
        relationships = list({r["id"]: r for r in relationships}.values())
        ok = 0
        errors = 0
        self._conn.execute("BEGIN TRANSACTION")
        try:
            for r in relationships:
                try:
                    self.add_relationship(
                        id=r["id"],
                        rel_type=r["type"],
                        source_id=r["source_id"],
                        target_id=r["target_id"],
                        properties=r.get("properties"),
                    )
                    ok += 1
                except Exception:
                    logger.warning("Failed to create rel %s", r.get("id"), exc_info=True)
                    errors += 1
            self._conn.execute("COMMIT")
        except Exception:
            logger.warning("Rel create transaction failed, rolling back", exc_info=True)
            try:
                self._conn.execute("ROLLBACK")
            except Exception:
                pass
            ok, errors = self._import_rels_individually(relationships)
        return {"relationships_created": ok, "errors": errors}

    # -- read ------------------------------------------------------------

    def get_node(self, node_id: str) -> dict[str, Any] | None:
        """Fetch a single node by ID."""
        result = self._conn.execute(
            "MATCH (n:Node {id: $id}) RETURN n.id, n.type, n.name, n.properties",
            parameters={"id": node_id},
        )
        if not result.has_next():
            return None
        return _row_to_node(result.get_next())

    def list_nodes(
        self,
        node_type: str,
        filters: dict[str, Any] | None = None,
        limit: int = 50,
    ) -> list[dict[str, Any]]:
        """List nodes of a given type, with optional property filters."""
        result = self._conn.execute(
            "MATCH (n:Node) WHERE n.type = $type RETURN n.id, n.type, n.name, n.properties",
            parameters={"type": node_type},
        )
        nodes: list[dict[str, Any]] = []
        while result.has_next() and len(nodes) < limit:
            n = _row_to_node(result.get_next())
            if filters and not matches_filters(n.get("properties") or {}, filters):
                continue
            nodes.append(n)
        return nodes

    def find_files_by_basename(
        self,
        basename: str,
        limit: int = 50,
    ) -> list[dict[str, Any]]:
        """Return File nodes whose ``properties.path`` ends in ``/<basename>``
        or equals ``<basename>`` (root-of-repo files).

        Suffix matching has no efficient predicate over the stored
        graph, so this method streams File nodes and filters in Python,
        stopping once *limit* matches accumulate.
        """
        suffix = "/" + basename
        result = self._conn.execute(
            "MATCH (n:Node) WHERE n.type = 'File' RETURN n.id, n.type, n.name, n.properties",
        )
        matches: list[dict[str, Any]] = []
        while result.has_next() and len(matches) < limit:
            n = _row_to_node(result.get_next())
            path = (n.get("properties") or {}).get("path") or ""
            if path == basename or path.endswith(suffix):
                matches.append(n)
        return matches

    def search_nodes(
        self,
        query: str,
        node_types: list[str] | None = None,
        limit: int = 50,
    ) -> list[dict[str, Any]]:
        """Search nodes by name (case-insensitive substring), with optional FTS.

        Tries FTS first, falls back to CONTAINS on name. Callers that must tell
        ranked results from the unranked fallback use
        :meth:`search_nodes_with_warning`.
        """
        return self.search_nodes_with_warning(query, node_types=node_types, limit=limit)[0]

    def search_nodes_with_warning(
        self,
        query: str,
        node_types: list[str] | None = None,
        limit: int = 50,
    ) -> tuple[list[dict[str, Any]], str | None]:
        """:meth:`search_nodes`, plus a warning when FTS failed and the results
        are the unranked substring fallback (None when FTS ran)."""
        from opentrace_agent.store.constants import INTERNAL_NODE_TYPES

        warning: str | None = None
        # Try FTS first
        try:
            fts_results = self._fts_search(query, limit * 2)
            if fts_results:
                type_set = set(node_types) if node_types else None
                nodes: list[dict[str, Any]] = []
                for node_id, _score in fts_results:
                    n = self.get_node(node_id)
                    if n is None:
                        continue
                    if n["type"] in INTERNAL_NODE_TYPES:
                        continue
                    if type_set and n["type"] not in type_set:
                        continue
                    nodes.append(n)
                    if len(nodes) >= limit:
                        break
                return nodes, None
        except FTSUnavailableError as exc:
            # Already logged once when the extension failed to load.
            warning = f"{exc} Results are substring matches on node names, unranked."
        except Exception as exc:  # noqa: BLE001 — degrade, but say so
            logger.warning("Full-text search failed (%s); using substring fallback", exc)
            warning = f"Full-text search failed ({exc}). Results are substring matches on node names, unranked."

        # Substring fallback
        q = query.lower()
        result = self._conn.execute(
            "MATCH (n:Node) WHERE lower(n.name) CONTAINS $query AND n.type <> $meta "
            "RETURN n.id, n.type, n.name, n.properties",
            parameters={"query": q, "meta": self._METADATA_TYPE},
        )
        type_set = set(node_types) if node_types else None
        nodes = []
        while result.has_next() and len(nodes) < limit:
            n = _row_to_node(result.get_next())
            if type_set and n["type"] not in type_set:
                continue
            nodes.append(n)
        return nodes, warning

    def search_graph(
        self,
        query: str,
        hops: int = 2,
        limit: int = 50,
    ) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
        """Search nodes then expand their neighborhood via BFS.

        Returns (nodes, relationships).
        """
        hops = max(0, min(hops, 5))

        match_nodes = self.search_nodes(query, limit=limit)
        if not match_nodes:
            return [], []

        node_map: dict[str, dict[str, Any]] = {}
        rel_map: dict[str, dict[str, Any]] = {}

        for n in match_nodes:
            node_map[n["id"]] = n

        if hops > 0:
            for n in match_nodes:
                traversal = self.traverse(n["id"], direction="both", max_depth=hops)
                for t in traversal:
                    nid = t["node"]["id"]
                    if nid not in node_map:
                        node_map[nid] = t["node"]
                    rid = t["relationship"]["id"]
                    if rid not in rel_map:
                        rel_map[rid] = t["relationship"]
        else:
            # hops=0: return only relationships between matched nodes
            for r in self.list_relationships_for_nodes(set(node_map.keys()), limit * 2):
                rel_map[r["id"]] = r

        return list(node_map.values()), list(rel_map.values())

    # -- traversal -------------------------------------------------------

    def traverse(
        self,
        node_id: str,
        direction: str = "outgoing",
        max_depth: int = 3,
        relationship_type: str | None = None,
        relationship_types: list[str] | None = None,
        vault_scope: str | None = None,
        confidence_threshold: float | None = None,
    ) -> list[dict[str, Any]]:
        """BFS traversal from a starting node.

        Parameters
        ----------
        relationship_type
            Single rel-type filter (legacy single-string form).
        relationship_types
            Allowlist of rel types — when set, only these rel types traverse.
            Supersedes ``relationship_type`` if both are passed.
        vault_scope
            When set, only neighbours that belong to that vault are traversed.
            Membership follows ``CONTAINS`` edges — see :meth:`vault_member_ids`.
        confidence_threshold
            When > 0, relationships whose ``properties.confidence`` is below
            this value are skipped. Edges without a ``confidence`` property
            (or with a non-numeric one) are kept.

        Returns a list of ``{node, relationship, depth}`` dicts.
        """
        # Verify start node exists
        if self.get_node(node_id) is None:
            raise ValueError(f"node not found: {node_id}")

        rel_filter: set[str] | None
        if relationship_types:
            rel_filter = set(relationship_types)
        elif relationship_type:
            rel_filter = {relationship_type}
        else:
            rel_filter = None

        visited: set[str] = {node_id}
        results: list[dict[str, Any]] = []
        # Resolve vault membership ONCE (see vault_member_ids): a KnowledgeDoc
        # has no `vault` property, so filtering on one returned no documents.
        scope_ids = self.vault_member_ids(vault_scope) if vault_scope is not None else None

        queue: deque[tuple[str, int]] = deque([(node_id, 0)])

        while queue:
            curr_id, depth = queue.popleft()
            if depth >= max_depth:
                continue

            neighbors = self._get_neighbors(curr_id, direction)
            for nb_node, nb_rel in neighbors:
                if rel_filter is not None and nb_rel["type"] not in rel_filter:
                    continue
                if scope_ids is not None and nb_node["id"] not in scope_ids:
                    continue
                if confidence_threshold is not None and confidence_threshold > 0:
                    rel_props = nb_rel.get("properties") or {}
                    rel_conf = rel_props.get("confidence")
                    if rel_conf is not None:
                        try:
                            if float(rel_conf) < confidence_threshold:
                                continue
                        except (TypeError, ValueError):
                            pass
                if nb_node["id"] in visited:
                    continue
                visited.add(nb_node["id"])
                results.append(
                    {
                        "node": nb_node,
                        "relationship": nb_rel,
                        "depth": depth + 1,
                    }
                )
                queue.append((nb_node["id"], depth + 1))

        return results

    # -- stats -----------------------------------------------------------

    def get_stats(self) -> dict[str, Any]:
        """Return aggregate counts: total_nodes, total_edges, nodes_by_type."""
        result = self._conn.execute(
            "MATCH (n:Node) WHERE n.type <> $meta RETURN n.type, count(n)",
            parameters={"meta": self._METADATA_TYPE},
        )
        nodes_by_type: dict[str, int] = {}
        total_nodes = 0
        while result.has_next():
            row = result.get_next()
            ntype = str(row[0])
            count = int(row[1])
            nodes_by_type[ntype] = count
            total_nodes += count

        result = self._conn.execute("MATCH ()-[r:RELATES]->() RETURN count(r)")
        total_edges = 0
        if result.has_next():
            total_edges = int(result.get_next()[0])

        return {
            "total_nodes": total_nodes,
            "total_edges": total_edges,
            "nodes_by_type": nodes_by_type,
        }

    # -- clusters (node metadata, not graph data) -------------------------
    #
    # A cluster is derived from an already-indexed graph, so it is stored as
    # the ``cluster`` property on each member rather than as a node with
    # membership edges. Nothing here needs to be excluded from a traversal, a
    # degree count, or a node census, because none of it is a node or an edge.
    # The per-cluster summary (label, cohesion, god flag) is recomputed from
    # the partition by ``retrieval.clusters`` rather than persisted.
    #
    # Distinct from the ``Cluster`` *node type* in constants.py, which is a
    # runtime/observability concept (a k8s cluster) with no producer today.

    CLUSTER_PROPERTY = "cluster"
    # The property was briefly named ``community``; swept on clear so a
    # pre-rename DB carries no ghost key after a re-cluster.
    _LEGACY_CLUSTER_PROPERTY = "community"

    def _warn_if_only_legacy_clusters(self, *, saw_legacy: bool, saw_current: bool) -> None:
        """Warn once when a graph is partitioned under the pre-rename key.

        Nothing reads ``community`` any more, so such a graph does not error —
        it reads as *un-partitioned*, and every cluster consumer (summaries,
        bridges, cross-domain, all three exporters) quietly returns nothing.
        An empty result is indistinguishable from "never clustered", so say
        which one it is rather than letting the data appear to vanish.

        Deliberately a warning and not a read fallback: honouring the old key
        would keep it alive in every read path and leave two spellings of the
        same property in circulation indefinitely. Re-clustering is cheap and
        ``clear_clusters`` sweeps the old key, so one run ends the ambiguity.
        """
        if saw_current or not saw_legacy or self._warned_legacy_clusters:
            return
        self._warned_legacy_clusters = True
        logger.warning(
            "Graph carries the pre-rename `%s` property but no `%s` property, so it reads as "
            "un-clustered and every cluster query will return empty. Re-run `opentraceai cluster`.",
            self._LEGACY_CLUSTER_PROPERTY,
            self.CLUSTER_PROPERTY,
        )

    def iter_analysis_graph(
        self,
        *,
        exclude_types: tuple[str, ...] = (NODE_TYPE_INDEX_METADATA,),
    ) -> tuple[list[dict[str, Any]], list[tuple[str, str]]]:
        """Return (nodes, edges) for analytical workloads (clustering, exports).

        Each node carries its ``cluster`` id when one has been assigned, so
        callers get the partition without a second query per node.
        """
        node_result = self._conn.execute(
            "MATCH (n:Node) WHERE NOT n.type IN $excl RETURN n.id, n.type, n.name, n.properties",
            parameters={"excl": list(exclude_types)},
        )
        nodes: list[dict[str, Any]] = []
        saw_legacy = False
        saw_current = False
        while node_result.has_next():
            r = node_result.get_next()
            props = _parse_props(r[3]) or {}
            node: dict[str, Any] = {"id": str(r[0]), "type": str(r[1]), "name": str(r[2])}
            cluster = props.get(self.CLUSTER_PROPERTY)
            if cluster is not None:
                node[self.CLUSTER_PROPERTY] = cluster
                saw_current = True
            elif self._LEGACY_CLUSTER_PROPERTY in props:
                saw_legacy = True
            nodes.append(node)
        self._warn_if_only_legacy_clusters(saw_legacy=saw_legacy, saw_current=saw_current)

        edge_result = self._conn.execute(
            "MATCH (a:Node)-[r:RELATES]->(b:Node) WHERE NOT a.type IN $excl AND NOT b.type IN $excl RETURN a.id, b.id",
            parameters={"excl": list(exclude_types)},
        )
        edges: list[tuple[str, str]] = []
        while edge_result.has_next():
            r = edge_result.get_next()
            edges.append((str(r[0]), str(r[1])))
        return nodes, edges

    def assign_clusters(self, assignments: dict[str, int]) -> int:
        """Stamp ``cluster`` onto each node in *assignments*; clear the rest.

        Idempotent by construction: every node's cluster property is
        rewritten from the given partition, so a re-cluster cannot leave a
        stale assignment behind the way orphaned Community nodes could.
        Returns the number of nodes stamped.
        """
        self.clear_clusters()
        stamped = 0
        for node_id, cluster_id in assignments.items():
            if self._merge_node_property(node_id, self.CLUSTER_PROPERTY, cluster_id):
                stamped += 1
        return stamped

    def clear_clusters(self) -> None:
        """Drop the ``cluster`` property (and its legacy spelling) everywhere."""
        keys = (self.CLUSTER_PROPERTY, self._LEGACY_CLUSTER_PROPERTY)
        result = self._conn.execute(
            "MATCH (n:Node) RETURN n.id, n.properties",
        )
        stale: list[tuple[str, tuple[str, ...]]] = []
        while result.has_next():
            r = result.get_next()
            props = _parse_props(r[1]) or {}
            present = tuple(k for k in keys if k in props)
            if present:
                stale.append((str(r[0]), present))
        for node_id, present in stale:
            for key in present:
                self._merge_node_property(node_id, key, None)
        self._drop_legacy_community_nodes()

    # Communities were briefly stored as nodes + MEMBER_OF_COMMUNITY edges (see
    # the note in code_graph.proto). A database written by that code still holds
    # them, and they are worse than inert: clustering would read them back as
    # ordinary nodes and partition its own previous output. There is no
    # migration system, so the sweep rides along with the clear that already
    # runs before every assignment.
    _LEGACY_COMMUNITY_TYPE = "Community"
    _LEGACY_MEMBERSHIP_REL = "MEMBER_OF_COMMUNITY"

    def _drop_legacy_community_nodes(self) -> None:
        try:
            self._conn.execute(
                "MATCH (a:Node)-[r:RELATES]->(b:Node) WHERE r.type = $rt DELETE r",
                parameters={"rt": self._LEGACY_MEMBERSHIP_REL},
            )
            self._conn.execute(
                "MATCH (n:Node) WHERE n.type = $t DETACH DELETE n",
                parameters={"t": self._LEGACY_COMMUNITY_TYPE},
            )
        except Exception:
            # Best-effort: a graph with no legacy rows is the normal case, and
            # failing to sweep must not block a re-cluster.
            logger.warning("clear_clusters: legacy Community sweep failed", exc_info=True)
        else:
            # The in-memory id mirrors can't be filtered in place after a
            # delete; invalidate so the next bulk import reloads them.
            self._node_ids = None
            self._rel_ids = None

    def _merge_node_property(self, node_id: str, key: str, value: Any) -> bool:
        """Set (or remove, when *value* is None) one property on one node.

        Properties are marshalled as a single JSON column, so a partial update
        is read-modify-write rather than a field assignment. Returns False when
        the node does not exist.
        """
        result = self._conn.execute(
            "MATCH (n:Node) WHERE n.id = $id RETURN n.properties",
            parameters={"id": node_id},
        )
        if not result.has_next():
            return False
        props = _parse_props(result.get_next()[0]) or {}
        if value is None:
            props.pop(key, None)
        else:
            props[key] = value
        self._conn.execute(
            "MATCH (n:Node) WHERE n.id = $id SET n.properties = $props",
            parameters={"id": node_id, "props": _marshal_props(props)},
        )
        return True

    def vault_member_ids(self, vault_name: str) -> set[str]:
        """Node ids belonging to *vault_name*: the vault node plus its members.

        Membership is the ``KnowledgeVault -CONTAINS-> KnowledgeDoc`` edge, NOT
        a per-node property. A ``KnowledgeDoc`` deliberately carries no
        ``vault`` property — it is content-addressed by sha and one document can
        belong to several vaults at once — so a property filter matches only the
        vault node itself and silently returns no documents. Every vault-scoped
        read must resolve membership through here.

        Returns an empty set when no such vault exists, which callers should
        treat as "scope matched nothing" rather than "scope not applied".
        """
        vault_id = f"vault::{vault_name}"
        if self.get_node(vault_id) is None:
            return set()
        ids = {vault_id}
        rows = self._conn.execute(
            "MATCH (v:Node)-[r:RELATES]->(d:Node) WHERE v.id = $vid AND r.type = 'CONTAINS' RETURN d.id",
            parameters={"vid": vault_id},
        )
        while rows.has_next():
            ids.add(str(rows.get_next()[0]))
        return ids

    def node_clusters(self) -> dict[str, int]:
        """Return ``{node_id: cluster_id}`` for every assigned node.

        One scan, so callers building a partition-wide view don't issue a
        query per node.
        """
        result = self._conn.execute("MATCH (n:Node) RETURN n.id, n.properties")
        out: dict[str, int] = {}
        saw_legacy = False
        while result.has_next():
            r = result.get_next()
            props = _parse_props(r[1]) or {}
            cluster = props.get(self.CLUSTER_PROPERTY)
            if cluster is not None:
                out[str(r[0])] = int(cluster)
            elif self._LEGACY_CLUSTER_PROPERTY in props:
                saw_legacy = True
        self._warn_if_only_legacy_clusters(saw_legacy=saw_legacy, saw_current=bool(out))
        return out

    def get_node_cluster(self, node_id: str) -> int | None:
        """Return the cluster id a node belongs to, or None if unassigned."""
        node = self.get_node(node_id)
        if node is None:
            return None
        props = node.get("properties") or {}
        cluster = props.get(self.CLUSTER_PROPERTY)
        # Single node, so "unassigned" is the common case and can't imply a
        # legacy graph — but this node carrying the old key and not the new
        # one is conclusive on its own.
        self._warn_if_only_legacy_clusters(
            saw_legacy=self._LEGACY_CLUSTER_PROPERTY in props,
            saw_current=cluster is not None,
        )
        return None if cluster is None else int(cluster)

    def list_god_nodes(self, limit: int = 20, exclude_types: tuple[str, ...] = ()) -> list[dict[str, Any]]:
        """Return top-degree non-synthetic nodes.

        Degree = inbound + outbound RELATES count. Excludes the index-metadata
        type by default; pass extra types in ``exclude_types`` to filter further.

        Cluster membership needs no exclusion here: it is a node property, so
        it contributes neither a node to rank nor an edge to count.
        """
        exclude = (NODE_TYPE_INDEX_METADATA, *exclude_types)
        result = self._conn.execute(
            "MATCH (n:Node) "
            "WHERE NOT n.type IN $excl "
            "OPTIONAL MATCH (n)-[r:RELATES]-() "
            "RETURN n.id, n.type, n.name, count(r) AS degree "
            "ORDER BY degree DESC LIMIT $lim",
            parameters={"excl": list(exclude), "lim": limit},
        )
        rows: list[dict[str, Any]] = []
        while result.has_next():
            r = result.get_next()
            rows.append(
                {
                    "id": str(r[0]),
                    "type": str(r[1]),
                    "name": str(r[2]),
                    "degree": int(r[3]),
                }
            )
        return rows

    def list_cross_cluster_bridges(self, limit: int = 50) -> list[dict[str, Any]]:
        """Return edges whose endpoints carry different ``cluster`` ids.

        Edges where either endpoint is unassigned are skipped — an unassigned
        node is not evidence of a boundary. Cluster *labels* are not attached
        here: they are derived from the partition, so ``retrieval.clusters``
        joins them on. Useful for surfacing cross-cluster couplings — places
        where two architecturally distinct regions touch.
        """
        clusters = self.node_clusters()
        if not clusters:
            return []

        result = self._conn.execute(
            "MATCH (a:Node)-[r:RELATES]->(b:Node) RETURN a.id, a.name, b.id, b.name, r.type",
        )
        rows: list[dict[str, Any]] = []
        while result.has_next():
            r = result.get_next()
            source_cluster = clusters.get(str(r[0]))
            target_cluster = clusters.get(str(r[2]))
            if source_cluster is None or target_cluster is None:
                continue
            if source_cluster == target_cluster:
                continue
            rows.append(
                {
                    "source_id": str(r[0]),
                    "source_name": str(r[1]),
                    "source_cluster_id": source_cluster,
                    "target_id": str(r[2]),
                    "target_name": str(r[3]),
                    "target_cluster_id": target_cluster,
                    "relation": str(r[4]),
                }
            )
            if len(rows) >= limit:
                break
        return rows

    # -- metadata --------------------------------------------------------

    _METADATA_ID_PREFIX = "_meta:index:"
    _METADATA_TYPE = NODE_TYPE_INDEX_METADATA

    def save_metadata(self, metadata: dict[str, Any]) -> None:
        """Store index metadata for a repo (upserted on each index run).

        The node ID is ``_meta:index:{repoId}`` so each repo keeps its own
        metadata entry.
        """
        repo_id = metadata.get("repoId", "unknown")
        self.add_node(
            id=f"{self._METADATA_ID_PREFIX}{repo_id}",
            node_type=self._METADATA_TYPE,
            name="index",
            properties=metadata,
        )

    def get_metadata(self) -> list[dict[str, Any]]:
        """Return all stored index metadata entries (one per indexed repo)."""
        result = self._conn.execute(
            "MATCH (n:Node) WHERE n.type = $meta RETURN n.properties",
            parameters={"meta": self._METADATA_TYPE},
        )
        entries: list[dict[str, Any]] = []
        while result.has_next():
            raw = result.get_next()[0]
            if props := _parse_props(raw):
                entries.append(props)
        return entries

    # -- Repository discovery -------------------------------------------

    def list_repository_ids(self) -> list[str]:
        """Return every Repository node id, ordered by id."""
        result = self._conn.execute("MATCH (n:Node) WHERE n.type = 'Repository' RETURN n.id ORDER BY n.id")
        ids: list[str] = []
        while result.has_next():
            ids.append(str(result.get_next()[0]))
        return ids

    def repository_exists(self, repo_id: str) -> bool:
        """True if a Repository node with id *repo_id* is in the graph."""
        result = self._conn.execute(
            "MATCH (n:Node) WHERE n.type = 'Repository' AND n.id = $id RETURN 1 LIMIT 1",
            parameters={"id": repo_id},
        )
        return result.has_next()

    def list_repositories(self) -> list[dict[str, Any]]:
        """Return ``{id, name, properties}`` for every Repository node, ordered by id.

        ``properties`` is always a dict; an unparseable stored value
        is coerced to ``{}`` so callers can do ``.get(...)`` without
        type-checking first.
        """
        result = self._conn.execute(
            "MATCH (n:Node) WHERE n.type = 'Repository' RETURN n.id, n.name, n.properties ORDER BY n.id"
        )
        rows: list[dict[str, Any]] = []
        while result.has_next():
            row = result.get_next()
            rows.append(
                {
                    "id": str(row[0]),
                    "name": str(row[1]),
                    "properties": _parse_props(row[2]) or {},
                }
            )
        return rows

    # -- Repository deletion (used by reindex) --------------------------

    def delete_repo(self, repo_id: str) -> dict[str, int]:
        """Remove every node and relationship belonging to ``repo_id``.

        Used by server-mode reindex (Fix #6, Q6d): before a fresh index
        of an already-indexed repo, we must wipe the existing rows so
        the bulk-import path doesn't hit primary-key collisions.

        Scope: nodes whose id is exactly ``repo_id`` (the Repository
        node itself), nodes whose id starts with ``f"{repo_id}/"`` (every
        directory/file/symbol scoped to that repo), and the metadata
        row at ``_meta:index:{repo_id}``. Global nodes (e.g. shared
        Dependency entries) survive — they belong to no single repo.

        Returns ``{"nodes_deleted": N, "relationships_deleted": M}``.
        """
        prefix = f"{repo_id}/"
        meta_id = f"{self._METADATA_ID_PREFIX}{repo_id}"

        # Pre-count for a meaningful return value. LadybugDB lacks a
        # `RETURN count(*)` from DETACH DELETE, so we count up front.
        node_count = self._conn.execute(
            "MATCH (n:Node) WHERE n.id = $repo_id OR n.id STARTS WITH $prefix OR n.id = $meta_id RETURN count(n)",
            parameters={"repo_id": repo_id, "prefix": prefix, "meta_id": meta_id},
        )
        nodes_deleted = 0
        if node_count.has_next():
            nodes_deleted = int(node_count.get_next()[0])

        rel_count = self._conn.execute(
            "MATCH (a:Node)-[r]->(b:Node) "
            "WHERE a.id = $repo_id OR a.id STARTS WITH $prefix OR a.id = $meta_id "
            "   OR b.id = $repo_id OR b.id STARTS WITH $prefix OR b.id = $meta_id "
            "RETURN count(r)",
            parameters={"repo_id": repo_id, "prefix": prefix, "meta_id": meta_id},
        )
        rels_deleted = 0
        if rel_count.has_next():
            rels_deleted = int(rel_count.get_next()[0])

        # DETACH DELETE drops the node plus all incident relationships
        # in a single statement, so we don't need a separate edge delete.
        self._conn.execute(
            "MATCH (n:Node) WHERE n.id = $repo_id OR n.id STARTS WITH $prefix OR n.id = $meta_id DETACH DELETE n",
            parameters={"repo_id": repo_id, "prefix": prefix, "meta_id": meta_id},
        )

        # The ids of the detach-deleted relationships aren't derivable from
        # the node-id prefix (any incident edge went with them), so the id
        # mirrors can't be filtered in place — invalidate both and let the
        # next bulk import reload them. Without this, a reindex would see
        # every node as "already existing" and drop the whole import.
        self._node_ids = None
        self._rel_ids = None

        return {"nodes_deleted": nodes_deleted, "relationships_deleted": rels_deleted}

    # -- lifecycle -------------------------------------------------------

    def close(self) -> None:
        """Release connection and database resources."""
        self._conn.close()
        self._db.close()

    def __enter__(self) -> GraphStore:
        return self

    def __exit__(self, *exc: object) -> None:
        self.close()

    def require_fts(self) -> None:
        """Raise :class:`FTSUnavailableError` unless ranked search can run."""
        if self.fts_error is not None:
            raise FTSUnavailableError(self.fts_error)

    # -- private helpers -------------------------------------------------

    def _fts_search(self, query: str, limit: int) -> list[tuple[str, float]]:
        """Run FTS query and return ``(node_id, score)`` sorted best-first.

        ``top := $limit`` selects the top-N by relevance but does NOT
        guarantee the *row order* is sorted by score, so we sort here. This
        matters because every caller truncates the list to its own smaller
        limit: unsorted, a top-scoring node could be dropped in favour of a
        much weaker one that merely arrived earlier. (Observed: a query where
        the second-best hit, a KnowledgeDoc, came back last behind six hits
        scoring a third as high — invisible at any sane limit.)

        Raises :class:`FTSUnavailableError` when the extension isn't loaded.
        """
        self.require_fts()
        result = self._conn.execute(
            "CALL QUERY_FTS_INDEX('Node', 'node_fts', $query, top := $limit) RETURN node.id, score",
            parameters={"query": query, "limit": limit},
        )
        results: list[tuple[str, float]] = []
        while result.has_next():
            row = result.get_next()
            results.append((str(row[0]), float(row[1])))
        results.sort(key=lambda r: r[1], reverse=True)
        return results

    def _get_neighbors(self, node_id: str, direction: str) -> list[tuple[dict[str, Any], dict[str, Any]]]:
        """Fetch immediate neighbors in the given direction.

        Returns list of (neighbor_node, relationship) tuples.
        """
        queries: list[str] = []
        if direction in ("outgoing", "both"):
            queries.append(
                "MATCH (a:Node {id: $id})-[r:RELATES]->(b:Node) "
                "RETURN r.id, r.type, r.properties, a.id AS src, b.id AS tgt, "
                "b.id AS nid, b.type AS ntype, b.name AS nname, b.properties AS nprops"
            )
        if direction in ("incoming", "both"):
            queries.append(
                "MATCH (a:Node {id: $id})<-[r:RELATES]-(b:Node) "
                "RETURN r.id, r.type, r.properties, b.id AS src, a.id AS tgt, "
                "b.id AS nid, b.type AS ntype, b.name AS nname, b.properties AS nprops"
            )

        pairs: list[tuple[dict[str, Any], dict[str, Any]]] = []
        for q in queries:
            result = self._conn.execute(q, parameters={"id": node_id})
            while result.has_next():
                vals = result.get_next()
                # [r.id, r.type, r.props, src, tgt, nid, ntype, nname, nprops]
                rel_props = _parse_props(vals[2])
                node_props = _parse_props(vals[8])
                rel = {
                    "id": str(vals[0]),
                    "type": str(vals[1]),
                    "properties": rel_props,
                    "source_id": str(vals[3]),
                    "target_id": str(vals[4]),
                }
                node = {
                    "id": str(vals[5]),
                    "type": str(vals[6]),
                    "name": str(vals[7]),
                    "properties": node_props,
                }
                pairs.append((node, rel))
        return pairs

    def degrees_for_nodes(self, node_ids: set[str]) -> dict[str, int]:
        """Return ``{node_id: total degree}`` for *node_ids*, in ONE query.

        Degree counts edges in both directions, matching what a
        ``traverse(direction="both", max_depth=1)`` neighbour count reports.
        Nodes with no edges are absent from the result — callers should treat
        a missing key as zero.

        **Use this instead of a per-node ``traverse`` in a loop.** Ranking N
        nodes by degree that way is N round-trips, each doing its own
        ``get_node`` existence check; on a vault with a few hundred documents
        that dominates the whole overview call.
        """
        if not node_ids:
            return {}
        result = self._conn.execute(
            "MATCH (a:Node)-[r:RELATES]-(b:Node) WHERE a.id IN $ids RETURN a.id AS id, count(r) AS degree",
            parameters={"ids": list(node_ids)},
        )
        degrees: dict[str, int] = {}
        while result.has_next():
            row = result.get_next()
            degrees[str(row[0])] = int(row[1])
        return degrees

    def list_relationships_for_nodes(
        self,
        node_ids: set[str],
        limit: int | None = 10000,
    ) -> list[dict[str, Any]]:
        """Return relationships where both endpoints are in *node_ids*.

        Pass ``limit=None`` for an unbounded listing (export needs every
        edge — a silent cap produces disconnected archives).
        """
        if not node_ids:
            return []
        limit_clause = f" LIMIT {int(limit)}" if limit is not None else ""
        result = self._conn.execute(
            "MATCH (a:Node)-[r:RELATES]->(b:Node) "
            "WHERE a.id IN $ids AND b.id IN $ids "
            "RETURN r.id, r.type, r.properties, a.id, b.id"
            f"{limit_clause}",
            parameters={"ids": list(node_ids)},
        )
        rels: list[dict[str, Any]] = []
        while result.has_next():
            vals = result.get_next()
            props = _parse_props(vals[2])
            rels.append(
                {
                    "id": str(vals[0]),
                    "type": str(vals[1]),
                    "properties": props,
                    "source_id": str(vals[3]),
                    "target_id": str(vals[4]),
                }
            )
        return rels


# ---------------------------------------------------------------------------
# Row parsing
# ---------------------------------------------------------------------------


def _row_to_node(row: list) -> dict[str, Any]:
    """Convert a result row [id, type, name, properties] to a node dict."""
    props = _parse_props(row[3])
    return {
        "id": str(row[0]),
        "type": str(row[1]),
        "name": str(row[2]),
        "properties": props,
    }
