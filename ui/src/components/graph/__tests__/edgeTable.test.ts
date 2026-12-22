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
import { EdgeTable, LinkCounter } from '../edgeTable';

describe('EdgeTable', () => {
  it('counts repeats and keeps source, target and label apart', () => {
    const t = new EdgeTable();
    expect(t.add(1, 2, 0)).toBe(1);
    expect(t.add(1, 2, 0)).toBe(2);
    expect(t.add(2, 1, 0)).toBe(1);
    expect(t.add(1, 2, 1)).toBe(1);
    expect(t.size).toBe(3);
    expect(t.count(1, 2, 0)).toBe(2);
    expect(t.count(9, 9, 9)).toBe(0);
  });

  it('matches a Map across growth, including large indices', () => {
    const t = new EdgeTable();
    const expected = new Map<string, number>();
    let seed = 7;
    const rand = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    let wrong = 0;
    for (let i = 0; i < 50_000; i++) {
      // Half clustered (likely repeats), half near the top of the range.
      const base = i % 2 ? 2 ** 22 - 300 : 0;
      const [s, d, l] = [base + rand(300), base + rand(300), rand(3)];
      const key = `${s},${d},${l}`;
      expected.set(key, (expected.get(key) ?? 0) + 1);
      if (t.add(s, d, l) !== expected.get(key)) wrong++;
    }
    expect(t.size).toBe(expected.size);
    for (const [key, n] of expected) {
      const [s, d, l] = key.split(',').map(Number);
      if (t.count(s, d, l) !== n) wrong++;
    }
    expect(wrong).toBe(0);
  });

  it('keeps counting edges whose indices are too big to pack', () => {
    const t = new EdgeTable();
    // Row offsets can pass the node count, and a graph can have many labels.
    const big: [number, number, number][] = [
      [2 ** 22, 0, 0],
      [0, 2 ** 22, 0],
      [0, 0, 256],
      [0, 1, 0], // what [0, 0, 256] would pack to
    ];
    for (const [s, d, l] of big) expect(t.count(s, d, l)).toBe(0);
    for (const [s, d, l] of big) expect(t.add(s, d, l)).toBe(1);
    for (const [s, d, l] of big) expect(t.add(s, d, l)).toBe(2);
    for (const [s, d, l] of big) expect(t.count(s, d, l)).toBe(2);
    expect(t.size).toBe(4);
  });
});

describe('LinkCounter', () => {
  it('identifies links by endpoint ids and label', () => {
    const c = new LinkCounter();
    expect(c.add('a', 'b', 'CALLS')).toBe(1);
    expect(c.add('a', 'b', 'IMPORTS')).toBe(1);
    expect(c.add('b', 'a', 'CALLS')).toBe(1);
    expect(c.add('a', 'b', 'CALLS')).toBe(2);
    expect(c.size).toBe(3);
    expect(c.count('a', 'z', 'CALLS')).toBe(0);
  });
});
