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

import { useMemo } from 'react';
import type Graph from 'graphology';
import type { GraphNode, GraphLink, FilterState } from './types';
import { edgeKey, getAdjacency } from './adjacency';

/**
 * The result when there is no search query and no selection — shared,
 * REFERENTIALLY STABLE empties. During live indexing nodes/links change
 * identity on every streamed batch; recomputing (and re-allocating) empty
 * results per batch would re-fire every downstream effect keyed on them
 * (e.g. the canvas's `setHighlight` effect) for no visual change. Consumers
 * treat these as read-only, like any other useHighlights result.
 */
const EMPTY_HIGHLIGHTS: {
  highlightNodes: Set<string>;
  highlightLinks: Set<string>;
  labelNodes: Set<string>;
  hopMap: Map<string, number>;
} = Object.freeze({
  highlightNodes: new Set<string>(),
  highlightLinks: new Set<string>(),
  labelNodes: new Set<string>(),
  hopMap: new Map<string, number>(),
});

/**
 * Compute highlight sets (nodes, links, labels) and a hop-distance map based on
 * the current search query, selected node, hop depth, and filter state.
 *
 * Adjacency (see adjacency.ts) leaves out hidden link types and links whose
 * endpoints belong to hidden node types, and is only built once something is
 * selected. With no query or selection nothing O(N+E) runs and the stable
 * `EMPTY_HIGHLIGHTS` is returned.
 */
export function useHighlights(
  _graph: Graph,
  _layoutReady: boolean,
  allNodes: GraphNode[],
  allLinks: GraphLink[],
  searchQuery: string,
  selectedNodeId: string | null,
  hops: number,
  filterState: FilterState,
): {
  highlightNodes: Set<string>;
  highlightLinks: Set<string>;
  labelNodes: Set<string>;
  hopMap: Map<string, number>;
} {
  // Whether anything can highlight at all. Mirrors the truthiness guards in
  // the result memo (`if (searchQuery)` / `if (selectedNodeId)`): when both
  // are inactive the result is empty regardless of graph content, so none of
  // the O(N+E) precomputation below needs to run.
  const active = !!searchQuery || !!selectedNodeId;

  // Neighbour lists for the selection walk. Lazy (built on the first
  // selection) and cached per link array, so later selections reuse it.
  const hasSelection = !!selectedNodeId;
  const adjacency = useMemo(
    () => (hasSelection ? getAdjacency(allNodes, allLinks, filterState) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only these two filters shape the adjacency
    [
      hasSelection,
      allNodes,
      allLinks,
      filterState.hiddenLinkTypes,
      filterState.hiddenNodeTypes,
    ],
  );

  // Compute highlights via search and/or BFS from selected node.
  return useMemo(() => {
    // No query, no selection → the loops below would produce empty sets.
    // Return the shared stable empties so per-batch nodes/links identity
    // changes during live indexing don't re-fire downstream effects.
    if (!active) return EMPTY_HIGHLIGHTS;

    const highlightNodes = new Set<string>();
    const highlightLinks = new Set<string>();
    const labelNodes = new Set<string>();
    const hopMap = new Map<string, number>();

    // Search: find nodes whose name, id, or type contain the query.
    if (searchQuery) {
      const q = searchQuery.toLowerCase();
      for (const node of allNodes) {
        if (
          node.name?.toLowerCase().includes(q) ||
          node.id.toLowerCase().includes(q) ||
          node.type.toLowerCase().includes(q)
        ) {
          highlightNodes.add(node.id);
          labelNodes.add(node.id);
        }
      }
    }

    // BFS from selected node up to `hops` depth for highlights,
    // but only up to min(2, hops) for labels.
    if (selectedNodeId) {
      const labelDepth = Math.min(2, hops);
      highlightNodes.add(selectedNodeId);
      labelNodes.add(selectedNodeId);
      hopMap.set(selectedNodeId, 0);
      const start = adjacency?.indexOf.get(selectedNodeId);
      if (adjacency && start !== undefined) {
        const { ids, offsets, neighbors, edges } = adjacency;
        const reached = new Set<number>([start]);
        let frontier = [start];
        for (let depth = 0; depth < hops && frontier.length > 0; depth++) {
          const next: number[] = [];
          for (const n of frontier) {
            for (let k = offsets[n]; k < offsets[n + 1]; k++) {
              const m = neighbors[k];
              if (!reached.has(m)) {
                reached.add(m);
                next.push(m);
                hopMap.set(ids[m], depth + 1);
              }
              if (depth < labelDepth) labelNodes.add(ids[m]);
            }
          }
          frontier = next;
        }
        // Light every edge BETWEEN reached nodes, not just the edge that first
        // reached each one: otherwise the outermost nodes look unconnected to
        // each other until the hop depth is raised.
        for (const n of reached) {
          highlightNodes.add(ids[n]);
          for (let k = offsets[n]; k < offsets[n + 1]; k++) {
            if (reached.has(neighbors[k])) {
              highlightLinks.add(edgeKey(adjacency, edges[k]));
            }
          }
        }
      }
    }

    return { highlightNodes, highlightLinks, labelNodes, hopMap };
  }, [active, allNodes, searchQuery, selectedNodeId, hops, adjacency]);
}
