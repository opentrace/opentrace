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
 * Adaptive render quality.
 *
 * Nobody can say up front whether a device will manage a given graph: it
 * depends on the GPU, the pixel density, how far edges stretch across the
 * screen, and what else is running. So the renderer measures the frames it
 * actually gets while the view is moving and steps down (or back up) a short
 * ladder of quality levels. Levels only ever thin out a MOVING view: a still one
 * shows every edge at every level, since it only has to be drawn once.
 */

export interface QualityLevel {
  /** Pixel-ratio cap while the view is moving. */
  motionPixelRatio: number;
  /** Pixel-ratio cap once the view is still. */
  stillPixelRatio: number;
  /** Most edges drawn per frame while the view is moving. A still view always
   *  draws all of them. */
  motionEdges: number;
  /** Bow edges into arcs (18 vertices per edge instead of 2). */
  curves: boolean;
  /** Blur the background behind a selection. */
  blur: boolean;
  /** Soft glow around the biggest nodes. */
  glow: boolean;
  /** Light pulses travelling along edges (needs continuous rendering). */
  pulses: boolean;
}

export const QUALITY_LEVELS: readonly QualityLevel[] = [
  {
    motionPixelRatio: 1.5,
    stillPixelRatio: 2,
    motionEdges: 120_000,
    curves: true,
    blur: true,
    glow: true,
    pulses: true,
  },
  {
    motionPixelRatio: 1.25,
    stillPixelRatio: 1.5,
    motionEdges: 40_000,
    curves: true,
    blur: true,
    glow: true,
    pulses: false,
  },
  {
    motionPixelRatio: 1,
    stillPixelRatio: 1.5,
    motionEdges: 12_000,
    curves: false,
    blur: false,
    glow: true,
    pulses: false,
  },
  {
    motionPixelRatio: 0.75,
    stillPixelRatio: 1,
    motionEdges: 4_000,
    curves: false,
    blur: false,
    glow: false,
    pulses: false,
  },
];

/** Slower than this on average (≈ 42 fps) and we step down. */
const SLOW_MS = 24;
/** Faster than this on average and there may be room to step up. */
const FAST_MS = 18;
/** Frames averaged before judging a level. */
const WINDOW = 14;
/** Fast frames needed before trying the next level up. */
const UPGRADE_FRAMES = 150;
/** A level that proved too slow is not retried for this long. */
const RETRY_AFTER_MS = 30_000;
/** Frames longer than this are stalls (tab switch, GC), not GPU load. */
const STALL_MS = 400;

/** Phones and tablets: dense screens, tight thermal and memory limits. */
export function isConstrainedDisplay(): boolean {
  return (
    typeof matchMedia === 'function' &&
    matchMedia('(pointer: coarse)').matches &&
    !matchMedia('(any-pointer: fine)').matches
  );
}

/** Level to start at, before anything has been measured. */
export function initialQuality(
  nodeCount: number,
  constrainedDevice: boolean,
): number {
  if (constrainedDevice) return nodeCount > 20_000 ? 3 : 2;
  return nodeCount > 50_000 ? 1 : 0;
}

export class QualityGovernor {
  level: number;
  private sum = 0;
  private count = 0;
  private fastFrames = 0;
  /** Average frame time that caused the last step down. */
  private slowBefore = 0;
  /** Consecutive steps down that made no difference. */
  private futileSteps = 0;
  private blockedUntil = 0;
  /** No stepping up again before this time. */
  private retryUpAt = 0;

  constructor(level = 0) {
    this.level = level;
  }

  get settings(): QualityLevel {
    return QUALITY_LEVELS[this.level];
  }

  /** Start over at `level` (a new graph was loaded). */
  reset(level: number): void {
    this.level = level;
    this.slowBefore = 0;
    this.futileSteps = 0;
    this.blockedUntil = 0;
    this.clearWindow();
  }

  /** Forget the current window; call when a run of consecutive frames ends. */
  clearWindow(): void {
    this.sum = 0;
    this.count = 0;
    this.fastFrames = 0;
  }

  /** Record the time between two consecutive animated frames.
   *  Returns true when the level changed. */
  sample(dt: number, now: number): boolean {
    if (dt <= 0 || dt > STALL_MS) return false;
    this.sum += dt;
    this.count++;
    this.fastFrames = dt < FAST_MS ? this.fastFrames + 1 : 0;
    if (this.count < WINDOW) return false;
    const average = this.sum / this.count;
    this.sum = 0;
    this.count = 0;

    // Did the previous step down help? If two in a row changed nothing, the
    // GPU isn't the limit (iOS low-power mode caps every page at 30 fps), so
    // give the detail back and stop trying for a while.
    if (this.slowBefore > 0) {
      const helped = average < this.slowBefore * 0.9;
      this.slowBefore = 0;
      if (helped) this.futileSteps = 0;
      else if (++this.futileSteps >= 2) {
        this.level = Math.max(0, this.level - this.futileSteps);
        this.futileSteps = 0;
        this.blockedUntil = now + RETRY_AFTER_MS;
        return true;
      }
    }

    if (
      average > SLOW_MS &&
      this.level < QUALITY_LEVELS.length - 1 &&
      now >= this.blockedUntil
    ) {
      this.level++;
      this.slowBefore = average;
      this.fastFrames = 0;
      this.retryUpAt = now + RETRY_AFTER_MS;
      return true;
    }
    if (
      this.level > 0 &&
      this.fastFrames >= UPGRADE_FRAMES &&
      now >= this.retryUpAt
    ) {
      this.level--;
      this.fastFrames = 0;
      return true;
    }
    return false;
  }
}
