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

import type { FilterState, GraphLink, GraphNode } from './types';

/** Extract a string ID from a link endpoint (handles string, number, and object forms). */
function endpointId(endpoint: string | number | GraphNode | undefined): string {
  if (typeof endpoint === 'string') return endpoint;
  if (typeof endpoint === 'object' && endpoint !== null) return endpoint.id;
  return String(endpoint);
}

/**
 * Undirected neighbour lists in compressed (CSR) form: the entries for node
 * `n` are `offsets[n] .. offsets[n + 1]`, each naming a neighbour and the edge
 * that reaches it. Two flat integer arrays instead of a Map of arrays of
 * objects, and edge keys are only built for edges a caller actually visits:
 * on a 360k-edge graph that turns a ~400 ms build into a few tens of ms.
 */
export interface Adjacency {
  indexOf: Map<string, number>;
  ids: string[];
  offsets: Uint32Array;
  neighbors: Uint32Array;
  edges: Uint32Array;
  edgeSource: Uint32Array;
  edgeTarget: Uint32Array;
}

export function edgeKey(adj: Adjacency, edge: number): string {
  return `${adj.ids[adj.edgeSource[edge]]}-${adj.ids[adj.edgeTarget[edge]]}`;
}

function buildAdjacency(
  nodes: GraphNode[],
  links: GraphLink[],
  hiddenLinkTypes: Set<string>,
  hiddenNodeTypes: Set<string>,
): Adjacency {
  const indexOf = new Map<string, number>();
  const ids: string[] = [];
  const hidden: boolean[] = [];
  const add = (id: string, isHidden: boolean): number => {
    let i = indexOf.get(id);
    if (i === undefined) {
      i = ids.length;
      indexOf.set(id, i);
      ids.push(id);
      hidden.push(isHidden);
    } else if (isHidden) {
      hidden[i] = true;
    }
    return i;
  };
  for (const n of nodes) add(n.id, hiddenNodeTypes.has(n.type));

  const edgeSource = new Uint32Array(links.length);
  const edgeTarget = new Uint32Array(links.length);
  let m = 0;
  for (const link of links) {
    if (hiddenLinkTypes.has(link.label)) continue;
    // Endpoints missing from `nodes` still connect (their type is unknown).
    const s = add(endpointId(link.source), false);
    const t = add(endpointId(link.target), false);
    if (hidden[s] || hidden[t]) continue;
    edgeSource[m] = s;
    edgeTarget[m] = t;
    m++;
  }

  const offsets = new Uint32Array(ids.length + 1);
  for (let e = 0; e < m; e++) {
    offsets[edgeSource[e] + 1]++;
    offsets[edgeTarget[e] + 1]++;
  }
  for (let i = 0; i < ids.length; i++) offsets[i + 1] += offsets[i];
  const cursor = offsets.slice(0, ids.length);
  const neighbors = new Uint32Array(m * 2);
  const edges = new Uint32Array(m * 2);
  for (let e = 0; e < m; e++) {
    const s = edgeSource[e];
    const t = edgeTarget[e];
    neighbors[cursor[s]] = t;
    edges[cursor[s]++] = e;
    neighbors[cursor[t]] = s;
    edges[cursor[t]++] = e;
  }
  return { indexOf, ids, offsets, neighbors, edges, edgeSource, edgeTarget };
}

interface CacheEntry {
  nodes: GraphNode[];
  hiddenLinkTypes: Set<string>;
  hiddenNodeTypes: Set<string>;
  adjacency: Adjacency;
}

/** Latest adjacency per link array. Kept after a deselect so selecting the
 *  next node is instant; freed with the link array itself. */
const cache = new WeakMap<GraphLink[], CacheEntry>();

export function getAdjacency(
  nodes: GraphNode[],
  links: GraphLink[],
  filter: Pick<FilterState, 'hiddenLinkTypes' | 'hiddenNodeTypes'>,
): Adjacency {
  const { hiddenLinkTypes, hiddenNodeTypes } = filter;
  const hit = cache.get(links);
  if (
    hit &&
    hit.nodes === nodes &&
    hit.hiddenLinkTypes === hiddenLinkTypes &&
    hit.hiddenNodeTypes === hiddenNodeTypes
  ) {
    return hit.adjacency;
  }
  const adjacency = buildAdjacency(
    nodes,
    links,
    hiddenLinkTypes,
    hiddenNodeTypes,
  );
  cache.set(links, { nodes, hiddenLinkTypes, hiddenNodeTypes, adjacency });
  return adjacency;
}
