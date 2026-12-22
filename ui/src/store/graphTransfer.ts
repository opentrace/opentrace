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

import type {
  GraphData,
  GraphLink,
  GraphNode,
} from '@opentrace/components/utils';

/**
 * A graph as it crosses from the store worker to the page.
 *
 * `postMessage` writes every string out in full each time it appears, and an
 * edge names two nodes whose ids are long paths: 360k edges came to well over
 * 100 MB, on both sides at once. Edges travel as indices instead, and share
 * the node id strings once they arrive.
 */
export interface PackedGraph {
  nodes: GraphNode[];
  /** Endpoint ids that aren't in `nodes`; they continue its numbering. */
  extraIds: string[];
  labels: string[];
  source: Uint32Array;
  target: Uint32Array;
  label: Uint16Array;
  /** Parallel to the edges; absent when no edge has properties. */
  properties?: GraphLink['properties'][];
}

export function packGraph({ nodes, links }: GraphData): PackedGraph {
  const indexOf = new Map<string, number>();
  nodes.forEach((n, i) => indexOf.set(n.id, i));
  const extraIds: string[] = [];
  const nodeIndex = (id: string): number => {
    let i = indexOf.get(id);
    if (i === undefined) {
      i = nodes.length + extraIds.length;
      indexOf.set(id, i);
      extraIds.push(id);
    }
    return i;
  };
  const labels: string[] = [];
  const labelOf = new Map<string, number>();
  const packed: PackedGraph = {
    nodes,
    extraIds,
    labels,
    source: new Uint32Array(links.length),
    target: new Uint32Array(links.length),
    label: new Uint16Array(links.length),
  };
  links.forEach((link, i) => {
    packed.source[i] = nodeIndex(link.source);
    packed.target[i] = nodeIndex(link.target);
    let l = labelOf.get(link.label);
    if (l === undefined) {
      l = labels.push(link.label) - 1;
      labelOf.set(link.label, l);
    }
    packed.label[i] = l;
  });
  if (links.some((l) => l.properties)) {
    packed.properties = links.map((l) => l.properties);
  }
  return packed;
}

export function unpackGraph(packed: PackedGraph): GraphData {
  const { nodes, extraIds, labels, source, target, label, properties } = packed;
  const idAt = (i: number) =>
    i < nodes.length ? nodes[i].id : extraIds[i - nodes.length];
  const links: GraphLink[] = new Array(source.length);
  for (let i = 0; i < source.length; i++) {
    links[i] = {
      source: idAt(source[i]),
      target: idAt(target[i]),
      label: labels[label[i]],
    };
    if (properties?.[i]) links[i].properties = properties[i];
  }
  return { nodes, links };
}

export function packedBuffers(packed: PackedGraph): Transferable[] {
  return [packed.source.buffer, packed.target.buffer, packed.label.buffer];
}
