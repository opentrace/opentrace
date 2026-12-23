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
 * Growing a graph as a sphere while it is being indexed.
 *
 * The Planet view ends with every node on a sphere whose radius follows the
 * node count. Dropping new nodes beside their parent and letting forces sort it
 * out never gets there: they pile up in clumps. So new nodes are placed on the
 * sphere to begin with, and the graph has its final shape at every moment.
 */

export interface Point3 {
  x: number;
  y: number;
  z: number;
}

/** Spots tried per node. All are drawn evenly over the sphere, so taking the
 *  one nearest the parent keeps families on the same side without letting them
 *  bunch up. */
const CANDIDATES = 6;

/** A spot on the sphere around the origin, on the same side as `near`. */
export function placeOnSphere(
  radius: number,
  near: Point3 | undefined,
  random: () => number = Math.random,
): Point3 {
  let best: Point3 = { x: 0, y: 0, z: radius };
  let bestCloseness = -Infinity;
  const tries = near ? CANDIDATES : 1;
  for (let i = 0; i < tries; i++) {
    const z = 2 * random() - 1;
    const angle = 2 * Math.PI * random();
    const ring = Math.sqrt(1 - z * z);
    const x = Math.cos(angle) * ring;
    const y = Math.sin(angle) * ring;
    const closeness = near ? x * near.x + y * near.y + z * near.z : 0;
    if (closeness > bestCloseness) {
      bestCloseness = closeness;
      best = { x: x * radius, y: y * radius, z: z * radius };
    }
  }
  return best;
}
