/*
 * Copyright 2026 OpenTrace Contributors
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

/**
 * How much of a graph is loaded for display (Settings → Graph Limits).
 *
 * There is no limit by default: the graph on screen is the whole graph. The
 * settings exist for people who want to lower that themselves.
 */

/** Stands for "no limit". A plain integer, so it is valid in a query and in the
 *  server's `maxNodes` / `maxEdges` parameters. */
export const NO_GRAPH_LIMIT = 1_000_000_000;

const KEYS = { nodes: 'ot:maxVisNodes', edges: 'ot:maxVisEdges' } as const;
type LimitKind = keyof typeof KEYS;

/** The saved limit, or {@link NO_GRAPH_LIMIT}. */
export function loadGraphLimit(kind: LimitKind): number {
  try {
    const n = Number(localStorage.getItem(KEYS[kind]));
    return Number.isInteger(n) && n > 0 ? n : NO_GRAPH_LIMIT;
  } catch {
    return NO_GRAPH_LIMIT; // no localStorage (SSR, sandboxed iframe)
  }
}

export function saveGraphLimit(kind: LimitKind, limit: number): void {
  if (limit >= NO_GRAPH_LIMIT) localStorage.removeItem(KEYS[kind]);
  else localStorage.setItem(KEYS[kind], String(limit));
}
