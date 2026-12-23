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

import {
  BufferAttribute,
  BufferGeometry,
  type Color,
  LineSegments,
  type Scene,
  type ShaderMaterial,
} from 'three';
import { createEdgeMaterial } from './edgeMaterial';

/**
 * Light pulses: short comet tails that travel along edges from source to
 * target, so a resting graph looks like a system with traffic in it.
 *
 * A few dozen at a time, whatever the graph size, so the cost per frame is
 * fixed. The real price is that the scene has to be redrawn continuously;
 * ThreeRenderer decides when that is affordable (see pulsesWanted there).
 */

const COUNT = 44;
/** Segments per tail: enough to follow a curved edge smoothly. */
const SEGMENTS = 7;
/** Tail length as a fraction of the edge. */
const TAIL = 0.3;
const MIN_MS = 900;
const MAX_MS = 2100;

export interface PulseEdge {
  /** Offsets of the endpoints' x in the position array. */
  source: number;
  target: number;
  color: Color;
}

interface Pulse {
  edge: PulseEdge | null;
  start: number;
  duration: number;
}

export class EdgePulses {
  private readonly geometry = new BufferGeometry();
  private readonly material: ShaderMaterial = createEdgeMaterial();
  readonly object: LineSegments;
  private readonly position: BufferAttribute;
  private readonly color: BufferAttribute;
  private readonly alpha: BufferAttribute;
  private readonly pulses: Pulse[] = [];

  private readonly scene: Scene;

  constructor(scene: Scene) {
    this.scene = scene;
    const vertices = COUNT * SEGMENTS * 2;
    this.position = new BufferAttribute(new Float32Array(vertices * 3), 3);
    this.color = new BufferAttribute(new Float32Array(vertices * 3), 3);
    this.alpha = new BufferAttribute(new Float32Array(vertices), 1);
    this.geometry.setAttribute('position', this.position);
    this.geometry.setAttribute('aColor', this.color);
    this.geometry.setAttribute('aAlpha', this.alpha);
    this.object = new LineSegments(this.geometry, this.material);
    this.object.frustumCulled = false;
    this.object.renderOrder = 2;
    this.object.visible = false;
    scene.add(this.object);
    for (let i = 0; i < COUNT; i++) {
      this.pulses.push({ edge: null, start: 0, duration: 1 });
    }
  }

  /** Drop every pulse in flight (the edges they refer to are gone). */
  clear(): void {
    for (const p of this.pulses) p.edge = null;
    this.object.visible = false;
  }

  /**
   * Advance all pulses and rewrite their geometry.
   * `pick` supplies the next edge for a finished pulse (null = none to show).
   * `sag` matches the bow of the curved edges; 0 for straight ones.
   */
  update(
    now: number,
    positions: Float32Array,
    sag: number,
    is3D: boolean,
    pick: () => PulseEdge | null,
  ): void {
    this.object.visible = true;
    this.material.depthTest = is3D;
    const pos = this.position.array as Float32Array;
    const col = this.color.array as Float32Array;
    const alp = this.alpha.array as Float32Array;
    const point = [0, 0, 0];

    for (let i = 0; i < COUNT; i++) {
      const p = this.pulses[i];
      if (!p.edge || now >= p.start + p.duration) {
        const fresh = p.edge === null;
        p.edge = pick();
        p.duration = MIN_MS + Math.random() * (MAX_MS - MIN_MS);
        // Stagger the first round so they don't all set off together.
        p.start = now + (fresh ? Math.random() * MAX_MS : Math.random() * 300);
      }
      const base = i * SEGMENTS * 2;
      const t = p.edge ? (now - p.start) / p.duration : -1;
      if (!p.edge || t < 0) {
        alp.fill(0, base, base + SEGMENTS * 2);
        continue;
      }
      const { source: a, target: b, color } = p.edge;
      const ax = positions[a];
      const ay = positions[a + 1];
      const az = positions[a + 2];
      const dx = positions[b] - ax;
      const dy = positions[b + 1] - ay;
      const dz = positions[b + 2] - az;
      // Control point, bowed exactly like curvedEdgeMaterial's vertex shader.
      let bx = is3D ? -dz : -dy;
      let by = is3D ? 0 : dx;
      let bz = is3D ? dx : 0;
      const bl = Math.hypot(bx, by, bz);
      const len = Math.hypot(dx, dy, dz);
      const k = bl > 1e-6 ? (len * sag) / bl : 0;
      bx = dx / 2 + bx * k;
      by = dy / 2 + by * k;
      bz = dz / 2 + bz * k;
      const at = (u: number) => {
        const c = 2 * u * (1 - u);
        point[0] = ax + bx * c + dx * u * u;
        point[1] = ay + by * c + dy * u * u;
        point[2] = az + bz * c + dz * u * u;
      };
      // The head runs past the end so the tail drains into the target.
      const head = t * (1 + TAIL);
      for (let s = 0; s < SEGMENTS; s++) {
        for (let e = 0; e < 2; e++) {
          const along = (s + e) / SEGMENTS; // 0 tail tip, 1 head
          const u = Math.min(1, Math.max(0, head - TAIL * (1 - along)));
          at(u);
          const v = base + s * 2 + e;
          pos[v * 3] = point[0];
          pos[v * 3 + 1] = point[1];
          pos[v * 3 + 2] = point[2];
          col[v * 3] = color.r;
          col[v * 3 + 1] = color.g;
          col[v * 3 + 2] = color.b;
          alp[v] = along * along * 0.95;
        }
      }
    }
    this.position.needsUpdate = true;
    this.color.needsUpdate = true;
    this.alpha.needsUpdate = true;
  }

  dispose(): void {
    this.scene.remove(this.object);
    this.geometry.dispose();
    this.material.dispose();
  }
}
