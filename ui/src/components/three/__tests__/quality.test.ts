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
import { initialQuality, QUALITY_LEVELS, QualityGovernor } from '../quality';

/** Feed `frames` frames of `dt` ms, or of `dt(level)` ms. */
function run(
  g: QualityGovernor,
  frames: number,
  dt: number | ((level: number) => number),
  from = 0,
): number {
  let now = from;
  for (let i = 0; i < frames; i++) {
    const ms = typeof dt === 'number' ? dt : dt(g.level);
    now += ms;
    g.sample(ms, now);
  }
  return now;
}

describe('QualityGovernor', () => {
  it('stays at full quality on a device that keeps up', () => {
    const g = new QualityGovernor(0);
    run(g, 600, 16.7);
    expect(g.level).toBe(0);
  });

  it('steps down only as far as needed', () => {
    const g = new QualityGovernor(0);
    // Each level halves the cost: 70 → 35 → 17.5 ms.
    run(g, 400, (level) => 70 / 2 ** level);
    expect(g.level).toBe(2);
  });

  it('bottoms out on a very slow device', () => {
    const g = new QualityGovernor(0);
    run(g, 400, (level) => 300 / 1.5 ** level);
    expect(g.level).toBe(QUALITY_LEVELS.length - 1);
  });

  it('gives detail back when the frame rate is capped, not when the GPU is slow', () => {
    const g = new QualityGovernor(0);
    run(g, 200, 33.3); // iOS low-power mode
    expect(g.level).toBe(0);
  });

  it('climbs back when the load goes away, but not straight away', () => {
    const g = new QualityGovernor(0);
    const now = run(g, 100, (level) => (level === 0 ? 40 : 16));
    expect(g.level).toBe(1);
    run(g, 200, 16, now);
    expect(g.level).toBe(1);
    run(g, 400, 16, now + 31_000);
    expect(g.level).toBe(0);
  });

  it('ignores stalls such as a tab switch', () => {
    const g = new QualityGovernor(0);
    run(g, 100, 2000);
    expect(g.level).toBe(0);
  });

  it('starts lower for big graphs and constrained devices', () => {
    expect(initialQuality(5_000, false)).toBe(0);
    expect(initialQuality(140_000, false)).toBe(1);
    expect(initialQuality(5_000, true)).toBe(2);
    expect(initialQuality(140_000, true)).toBe(3);
  });
});
