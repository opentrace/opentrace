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

import { describe, expect, it } from 'vitest';
import { packGraph, unpackGraph } from '../graphTransfer';

describe('packGraph / unpackGraph', () => {
  const nodes = [
    { id: 'a', name: 'A', type: 'File' },
    { id: 'b', name: 'B', type: 'Function', properties: { language: 'go' } },
  ];

  it('round-trips through a message, including unknown endpoints', () => {
    const graph = {
      nodes,
      links: [
        { source: 'a', target: 'b', label: 'DEFINES' },
        { source: 'b', target: 'gone', label: 'CALLS' },
        { source: 'gone', target: 'a', label: 'CALLS' },
      ],
    };
    expect(unpackGraph(structuredClone(packGraph(graph)))).toEqual(graph);
  });

  it('keeps the properties of the edges that have them', () => {
    const graph = {
      nodes,
      links: [
        { source: 'a', target: 'b', label: 'X', properties: { n: 1 } },
        { source: 'b', target: 'a', label: 'Y' },
      ],
    };
    expect(unpackGraph(structuredClone(packGraph(graph)))).toEqual(graph);
  });
});
