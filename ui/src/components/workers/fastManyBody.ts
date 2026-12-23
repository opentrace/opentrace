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
 * Barnes-Hut repulsion over flat typed arrays: a drop-in for d3-force-3d's
 * `forceManyBody` (same formula, same `theta` acceptance test, same softening
 * below unit distance), for uniform strength.
 *
 * d3 rebuilds a tree of JS objects every tick and walks it through closures.
 * On a large graph that force is ~99% of the layout's time, most of it
 * allocation and pointer chasing. Here the tree lives in reusable typed arrays
 * and nodes are visited in tree order, so neighbouring nodes walk (and re-use
 * the cache lines of) nearly the same cells.
 */

interface BodyNode {
  x?: number;
  y?: number;
  z?: number | null;
  vx?: number;
  vy?: number;
  vz?: number | null;
}

export interface FastManyBody {
  (alpha: number): void;
  /** d3 passes the dimension count as a third argument its types omit. */
  initialize(nodes: BodyNode[], random: () => number, nDim?: number): void;
  strength(value: number): FastManyBody;
  theta(value: number): FastManyBody;
}

/** Coincident nodes would subdivide forever; past this depth they share a leaf. */
const MAX_DEPTH = 32;

export function fastManyBody(): FastManyBody {
  let nodes: BodyNode[] = [];
  let random: () => number = Math.random;
  let is3D = false;
  let strength = -30;
  let theta2 = 0.81;

  // Per node
  let px = new Float64Array(0);
  let py = new Float64Array(0);
  let pz = new Float64Array(0);
  /** Next node sharing a leaf (coincident nodes), or -1. */
  let chain = new Int32Array(0);
  let order = new Int32Array(0);

  // Per cell. `child` holds 8 slots: 0 empty, > 0 a cell, < 0 a leaf node ~i.
  let capacity = 0;
  let child = new Int32Array(0);
  let mass = new Float64Array(0);
  let cx = new Float64Array(0);
  let cy = new Float64Array(0);
  let cz = new Float64Array(0);
  let width2 = new Float64Array(0);
  let cells = 0;
  let stack = new Int32Array(1024);

  function growCells(): void {
    const next = Math.max(1024, capacity * 2);
    const copy = (a: Float64Array): Float64Array<ArrayBuffer> => {
      const b = new Float64Array(next);
      b.set(a);
      return b;
    };
    const c = new Int32Array(next * 8);
    c.set(child);
    child = c;
    mass = copy(mass);
    cx = copy(cx);
    cy = copy(cy);
    cz = copy(cz);
    width2 = copy(width2);
    capacity = next;
  }

  function newCell(width: number): number {
    if (cells === capacity) growCells();
    const c = cells++;
    child.fill(0, c * 8, c * 8 + 8);
    width2[c] = width * width;
    return c;
  }

  function buildTree(n: number): void {
    let x0 = Infinity;
    let y0 = Infinity;
    let z0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    let z1 = -Infinity;
    for (let i = 0; i < n; i++) {
      const node = nodes[i];
      const x = (px[i] = node.x ?? 0);
      const y = (py[i] = node.y ?? 0);
      const z = (pz[i] = is3D ? (node.z ?? 0) : 0);
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
      if (z < z0) z0 = z;
      if (z > z1) z1 = z;
    }
    const size = Math.max(x1 - x0, y1 - y0, z1 - z0, 1e-6) * 1.0001;
    const rootHalf = size / 2;
    const rx = (x0 + x1) / 2;
    const ry = (y0 + y1) / 2;
    const rz = (z0 + z1) / 2;
    cells = 0;
    newCell(size);

    for (let i = 0; i < n; i++) {
      chain[i] = -1;
      const x = px[i];
      const y = py[i];
      const z = pz[i];
      let c = 0;
      let mx = rx;
      let my = ry;
      let mz = rz;
      let half = rootHalf;
      for (let depth = 0; ; depth++) {
        const q = (x >= mx ? 1 : 0) | (y >= my ? 2 : 0) | (z >= mz ? 4 : 0);
        const slot = c * 8 + q;
        const occupant = child[slot];
        if (occupant === 0) {
          child[slot] = ~i;
          break;
        }
        half /= 2;
        mx += x >= mx ? half : -half;
        my += y >= my ? half : -half;
        mz += z >= mz ? half : -half;
        if (occupant > 0) {
          c = occupant;
          continue;
        }
        const other = ~occupant;
        if (
          depth >= MAX_DEPTH ||
          (px[other] === x && py[other] === y && pz[other] === z)
        ) {
          chain[i] = other;
          child[slot] = ~i;
          break;
        }
        // Split: push the resident leaf one level down, then retry there.
        const cell = newCell(half * 2);
        child[slot] = cell; // re-read `child`: newCell may have grown it
        const oq =
          (px[other] >= mx ? 1 : 0) |
          (py[other] >= my ? 2 : 0) |
          (pz[other] >= mz ? 4 : 0);
        child[cell * 8 + oq] = occupant;
        c = cell;
      }
    }

    // Children always have larger ids than their parent, so one backwards pass
    // accumulates masses and centroids bottom-up.
    for (let c = cells - 1; c >= 0; c--) {
      let m = 0;
      let sx = 0;
      let sy = 0;
      let sz = 0;
      for (let k = c * 8, end = k + 8; k < end; k++) {
        const v = child[k];
        if (v > 0) {
          const w = mass[v];
          m += w;
          sx += cx[v] * w;
          sy += cy[v] * w;
          sz += cz[v] * w;
        } else if (v < 0) {
          for (let j = ~v; j !== -1; j = chain[j]) {
            m++;
            sx += px[j];
            sy += py[j];
            sz += pz[j];
          }
        }
      }
      mass[c] = m;
      cx[c] = sx / m;
      cy[c] = sy / m;
      cz[c] = sz / m;
    }

    // Depth-first leaf order.
    let o = 0;
    let top = 0;
    stack[top++] = 0;
    while (top > 0) {
      const c = stack[--top];
      for (let k = c * 8, end = k + 8; k < end; k++) {
        const v = child[k];
        if (v > 0) stack[top++] = v;
        else if (v < 0) {
          for (let j = ~v; j !== -1; j = chain[j]) order[o++] = j;
        }
      }
    }
  }

  const jiggle = (): number => (random() - 0.5) * 1e-6;

  const force = ((alpha: number): void => {
    const n = nodes.length;
    if (n < 2) return;
    if (px.length < n) {
      px = new Float64Array(n);
      py = new Float64Array(n);
      pz = new Float64Array(n);
      chain = new Int32Array(n);
      order = new Int32Array(n);
    }
    // Deepest possible walk pushes at most 7 siblings per level.
    if (stack.length < (MAX_DEPTH + 2) * 8) {
      stack = new Int32Array((MAX_DEPTH + 2) * 8);
    }
    buildTree(n);

    const w = strength * alpha;
    const invTheta2 = 1 / theta2;
    for (let s = 0; s < n; s++) {
      const i = order[s];
      const x = px[i];
      const y = py[i];
      const z = pz[i];
      let vx = 0;
      let vy = 0;
      let vz = 0;
      let top = 0;
      stack[top++] = 0;
      while (top > 0) {
        const c = stack[--top];
        for (let k = c * 8, end = k + 8; k < end; k++) {
          const v = child[k];
          if (v === 0) continue;
          if (v > 0) {
            const dx = cx[v] - x;
            const dy = cy[v] - y;
            const dz = cz[v] - z;
            let l = dx * dx + dy * dy + dz * dz;
            if (width2[v] * invTheta2 < l) {
              // Far enough away: treat the whole cell as one body.
              if (l < 1) l = Math.sqrt(l);
              const f = (w * mass[v]) / l;
              vx += dx * f;
              vy += dy * f;
              vz += dz * f;
            } else {
              stack[top++] = v;
            }
          } else {
            for (let j = ~v; j !== -1; j = chain[j]) {
              if (j === i) continue;
              let dx = px[j] - x;
              let dy = py[j] - y;
              let dz = pz[j] - z;
              if (dx === 0) dx = jiggle();
              if (dy === 0) dy = jiggle();
              if (is3D && dz === 0) dz = jiggle();
              let l = dx * dx + dy * dy + dz * dz;
              if (l < 1) l = Math.sqrt(l);
              const f = w / l;
              vx += dx * f;
              vy += dy * f;
              vz += dz * f;
            }
          }
        }
      }
      const node = nodes[i];
      node.vx = (node.vx ?? 0) + vx;
      node.vy = (node.vy ?? 0) + vy;
      if (is3D) node.vz = (node.vz ?? 0) + vz;
    }
  }) as FastManyBody;

  force.initialize = (list, rand, nDim = 2) => {
    nodes = list;
    random = rand;
    is3D = nDim > 2;
  };
  force.strength = (value) => {
    strength = value;
    return force;
  };
  force.theta = (value) => {
    theta2 = value * value;
    return force;
  };
  return force;
}
