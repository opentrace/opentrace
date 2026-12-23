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
 * Compact "have I seen this edge?" bookkeeping.
 *
 * Several places need to remember every edge of a graph (the live stream, the
 * renderer, the layout bridge). Doing that with a `Set` of `src-label-tgt`
 * strings costs 150–250 bytes per edge in EACH place, because node ids are
 * long paths. On a 360k-edge repo that added up to around 300 MB, which phones
 * don't have. Here each edge is three small integers packed into one double.
 */

/** How many distinct node indices (source and target alike) and label indices
 *  fit in a packed key. That is 22 + 22 + 8 = 52 bits, so a key is exact in a
 *  double. Edges outside these ranges still count, just less compactly. */
const NODE_RANGE = 2 ** 22;
const LABEL_RANGE = 2 ** 8;
const MIN_SLOTS = 1024;

/** Counts edges identified by (source, target, label) indices. An
 *  open-addressing hash table over typed arrays. */
export class EdgeTable {
  /** Packed key + 1; 0 marks a free slot. */
  private keys = new Float64Array(MIN_SLOTS);
  private counts = new Uint32Array(MIN_SLOTS);
  private used = 0;
  /** Edges whose indices don't fit in a packed key. Normally never created. */
  private oversized: Map<string, number> | null = null;

  /** Number of distinct edges. */
  get size(): number {
    return this.used + (this.oversized?.size ?? 0);
  }

  /** How many times this edge was added. */
  count(source: number, target: number, label = 0): number {
    if (!fits(source, target, label)) {
      return this.oversized?.get(`${source},${target},${label}`) ?? 0;
    }
    return this.counts[this.slotOf(pack(source, target, label))];
  }

  /** Add an edge once more; returns how many times it has now been added. */
  add(source: number, target: number, label = 0): number {
    if (!fits(source, target, label)) {
      const name = `${source},${target},${label}`;
      const n = (this.oversized?.get(name) ?? 0) + 1;
      (this.oversized ??= new Map()).set(name, n);
      return n;
    }
    const key = pack(source, target, label);
    let slot = this.slotOf(key);
    if (this.keys[slot] === 0) {
      if ((this.used + 1) * 3 > this.keys.length * 2) {
        this.grow();
        slot = this.slotOf(key);
      }
      this.keys[slot] = key;
      this.used++;
    }
    return ++this.counts[slot];
  }

  /** The slot holding `key`, or the free slot where it belongs. */
  private slotOf(key: number): number {
    const mask = this.keys.length - 1;
    const high = Math.floor(key / 2 ** 32);
    let h = Math.imul((key >>> 0) ^ Math.imul(high, 0x9e3779b1), 0x85ebca6b);
    h ^= h >>> 15;
    let slot = h & mask;
    while (this.keys[slot] !== 0 && this.keys[slot] !== key) {
      slot = (slot + 1) & mask;
    }
    return slot;
  }

  private grow(): void {
    const { keys, counts } = this;
    this.keys = new Float64Array(keys.length * 2);
    this.counts = new Uint32Array(keys.length * 2);
    for (let i = 0; i < keys.length; i++) {
      if (keys[i] === 0) continue;
      const slot = this.slotOf(keys[i]);
      this.keys[slot] = keys[i];
      this.counts[slot] = counts[i];
    }
  }
}

function fits(source: number, target: number, label: number): boolean {
  return source < NODE_RANGE && target < NODE_RANGE && label < LABEL_RANGE;
}

function pack(source: number, target: number, label: number): number {
  return (source * NODE_RANGE + target) * LABEL_RANGE + label + 1;
}

/** Gives each distinct string a small index. The strings are shared with
 *  their owner, not copied. */
export class Interner {
  private indices = new Map<string, number>();

  indexOf(value: string): number {
    let i = this.indices.get(value);
    if (i === undefined) {
      i = this.indices.size;
      this.indices.set(value, i);
    }
    return i;
  }
}

/** {@link EdgeTable} for callers that only have endpoint ids. */
export class LinkCounter {
  private ids = new Interner();
  private labels = new Interner();
  private table = new EdgeTable();

  /** Number of distinct links. */
  get size(): number {
    return this.table.size;
  }

  /** Add a link once more; returns how many times it has now been added. */
  add(source: string, target: string, label = ''): number {
    return this.table.add(
      this.ids.indexOf(source),
      this.ids.indexOf(target),
      this.labels.indexOf(label),
    );
  }

  count(source: string, target: string, label = ''): number {
    return this.table.count(
      this.ids.indexOf(source),
      this.ids.indexOf(target),
      this.labels.indexOf(label),
    );
  }
}
