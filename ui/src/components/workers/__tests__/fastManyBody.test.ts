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
import { forceManyBody } from 'd3-force-3d';
import { fastManyBody } from '../fastManyBody';

type N = {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
};

function cloud(n: number, dim: 2 | 3): N[] {
  let seed = 7;
  const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  return Array.from({ length: n }, () => ({
    x: (rand() - 0.5) * 900,
    y: (rand() - 0.5) * 900,
    z: dim === 3 ? (rand() - 0.5) * 900 : 0,
    vx: 0,
    vy: 0,
    vz: 0,
  }));
}

/** Exact pairwise sum, the ground truth both approximations aim for. */
function exact(nodes: N[], strength: number, alpha: number): number[][] {
  return nodes.map((a) => {
    const v = [0, 0, 0];
    for (const b of nodes) {
      if (a === b) continue;
      const d = [b.x - a.x, b.y - a.y, b.z - a.z];
      let l = d[0] ** 2 + d[1] ** 2 + d[2] ** 2;
      if (l < 1) l = Math.sqrt(l);
      for (let k = 0; k < 3; k++) v[k] += (d[k] * strength * alpha) / l;
    }
    return v;
  });
}

function relativeError(nodes: N[], truth: number[][]): number {
  let err = 0;
  let norm = 0;
  nodes.forEach((n, i) => {
    err +=
      (n.vx - truth[i][0]) ** 2 +
      (n.vy - truth[i][1]) ** 2 +
      (n.vz - truth[i][2]) ** 2;
    norm += truth[i][0] ** 2 + truth[i][1] ** 2 + truth[i][2] ** 2;
  });
  return Math.sqrt(err / norm);
}

describe('fastManyBody', () => {
  for (const dim of [2, 3] as const) {
    it(`matches the exact pairwise force in ${dim}D when theta is tiny`, () => {
      const nodes = cloud(300, dim);
      const truth = exact(nodes, -200, 0.5);
      const f = fastManyBody().strength(-200).theta(0.001);
      f.initialize(nodes, Math.random, dim);
      f(0.5);
      expect(relativeError(nodes, truth)).toBeLessThan(1e-9);
    });

    it(`is as accurate as d3 in ${dim}D at the layout's theta`, () => {
      const mine = cloud(2000, dim);
      const theirs = cloud(2000, dim);
      const truth = exact(mine, -200, 0.5);
      const f = fastManyBody().strength(-200).theta(1.5);
      f.initialize(mine, Math.random, dim);
      f(0.5);
      const d3 = forceManyBody().strength(-200).theta(1.5) as unknown as {
        (alpha: number): void;
        initialize(n: N[], r: () => number, d: number): void;
      };
      d3.initialize(theirs, Math.random, dim);
      d3(0.5);
      expect(relativeError(mine, truth)).toBeLessThan(
        relativeError(theirs, truth) * 1.1 + 0.005,
      );
    });
  }

  it('separates coincident nodes without looping or producing NaN', () => {
    const nodes = Array.from({ length: 50 }, () => ({
      x: 5,
      y: 5,
      z: 5,
      vx: 0,
      vy: 0,
      vz: 0,
    }));
    const f = fastManyBody().strength(-30).theta(1.5);
    f.initialize(nodes, Math.random, 3);
    f(1);
    expect(nodes.every((n) => Number.isFinite(n.vx + n.vy + n.vz))).toBe(true);
    expect(nodes.some((n) => n.vx !== 0)).toBe(true);
  });
});
