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

import { describe, it, expect } from 'vitest';
import { placeOnSphere, type Point3 } from '../sphereGrowth';

/** Repeatable random numbers in [0, 1). */
function seeded(seed = 7): () => number {
  return () => (seed = (seed * 48271) % 2147483647) / 2147483647;
}

describe('placeOnSphere', () => {
  it('always lands on the sphere', () => {
    const random = seeded();
    for (let i = 0; i < 200; i++) {
      const p = placeOnSphere(
        500,
        i % 2 ? { x: 1, y: 2, z: 3 } : undefined,
        random,
      );
      expect(Math.hypot(p.x, p.y, p.z)).toBeCloseTo(500, 6);
    }
  });

  it('keeps children on their parent’s side', () => {
    const random = seeded();
    const parent = { x: 0, y: 300, z: 0 };
    let sum = 0;
    for (let i = 0; i < 500; i++) sum += placeOnSphere(1, parent, random).y;
    expect(sum / 500).toBeGreaterThan(0.5);
  });

  it('stays evenly spread as a tree grows on it', () => {
    const random = seeded();
    const nodes: Point3[] = [placeOnSphere(1, undefined, random)];
    while (nodes.length < 8000) {
      const parent = nodes[Math.floor(random() * nodes.length)];
      nodes.push(placeOnSphere(1, parent, random));
    }
    // Each eighth of the sphere should hold about 1,000.
    const octants = new Array<number>(8).fill(0);
    for (const p of nodes) {
      octants[+(p.x > 0) + 2 * +(p.y > 0) + 4 * +(p.z > 0)]++;
    }
    expect(Math.min(...octants)).toBeGreaterThan(600);
    expect(Math.max(...octants)).toBeLessThan(1500);
  });
});
