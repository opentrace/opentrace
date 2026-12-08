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

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EmbedStage } from '../concurrent/stages';
import type { GraphNode } from '../types';
import type { GraphStore } from '../../../store/types';

// EmbedStage.ensureModel resolves the embedder via a dynamic import. The mock
// factory below replaces that module so tests can inject failure modes
// (init() rejects, embed() throws on a specific batch, etc.) without pulling
// in the real ONNX/transformers stack.
vi.mock('../../../runner/browser/enricher/embedder/workerEmbedder', () => ({
  WorkerEmbedder: vi.fn(),
}));

const fileNode = (id: string): GraphNode => ({
  id,
  type: 'File',
  name: id,
});

const makeStore = (): GraphStore => ({
  hasData: () => false,
  fetchGraph: vi.fn().mockResolvedValue({ nodes: [], links: [] }),
  fetchStats: vi.fn().mockResolvedValue({}),
  fetchMetadata: vi.fn().mockResolvedValue([]),
  clearGraph: vi.fn().mockResolvedValue(undefined),
  importBatch: vi.fn().mockResolvedValue({
    nodes_created: 0,
    relationships_created: 0,
  }),
  flush: vi.fn().mockResolvedValue(undefined),
  setEmbedder: vi.fn(),
  importVectors: vi.fn().mockResolvedValue(undefined),
  storeSource: vi.fn(),
  fetchSource: vi.fn().mockResolvedValue(null),
  searchNodes: vi.fn().mockResolvedValue([]),
  listNodes: vi.fn().mockResolvedValue([]),
  getNode: vi.fn().mockResolvedValue(null),
  traverse: vi.fn().mockResolvedValue([]),
});

describe('EmbedStage error visibility', () => {
  let consoleErrorSpy: ReturnType<typeof vi.spyOn>;
  let WorkerEmbedderMock: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const mod =
      await import('../../../runner/browser/enricher/embedder/workerEmbedder');
    WorkerEmbedderMock = vi.mocked(mod.WorkerEmbedder);
    WorkerEmbedderMock.mockReset();
  });

  afterEach(() => {
    consoleErrorSpy.mockRestore();
  });

  it('logs init failure and skips embedding without throwing', async () => {
    WorkerEmbedderMock.mockImplementation(function () {
      return {
        init: vi.fn().mockRejectedValue(new Error('test: init failed')),
        embed: vi.fn(),
        dimension: () => 384,
        dispose: vi.fn().mockResolvedValue(undefined),
      };
    });

    const store = makeStore();
    const stage = new EmbedStage({
      config: { enabled: true, model: 'test-model' },
      store,
    });
    stage.process(fileNode('a.ts'));
    stage.process(fileNode('b.ts'));

    // settle must not throw — graceful degradation is the design contract.
    await expect(stage.settle()).resolves.toBeUndefined();

    expect(consoleErrorSpy).toHaveBeenCalledWith(
      '[EmbedStage] embedder init failed:',
      expect.any(Error),
    );
    expect(stage.embeddedCount).toBe(0);
    expect(store.importVectors).not.toHaveBeenCalled();
    expect(store.setEmbedder).not.toHaveBeenCalled();
  });

  it('logs batch failure and continues with the next batch', async () => {
    let embedCallCount = 0;
    WorkerEmbedderMock.mockImplementation(function () {
      return {
        init: vi.fn().mockResolvedValue(undefined),
        embed: vi.fn().mockImplementation(async (texts: string[]) => {
          embedCallCount++;
          if (embedCallCount === 1) {
            throw new Error('test: toxic batch');
          }
          return texts.map(() => [0.1, 0.2, 0.3]);
        }),
        dimension: () => 3,
        dispose: vi.fn().mockResolvedValue(undefined),
      };
    });

    const store = makeStore();
    const stage = new EmbedStage({
      config: { enabled: true, model: 'test-model' },
      store,
    });

    // 16 nodes split into 2 batches of 8. Batch #1 throws, batch #2 succeeds.
    for (let i = 0; i < 16; i++) stage.process(fileNode(`f${i}.ts`));

    await stage.settle();

    expect(consoleErrorSpy).toHaveBeenCalledWith(
      expect.stringContaining('[EmbedStage] batch failed (offset 0, size 8)'),
      expect.any(Error),
    );
    // Second batch (8 vectors) was persisted; first batch was dropped.
    expect(stage.embeddedCount).toBe(8);
    expect(store.importVectors).toHaveBeenCalledTimes(1);
  });

  it('stops embedding between batches when cancelled', async () => {
    const embedMock = vi
      .fn()
      .mockImplementation(async (texts: string[]) =>
        texts.map(() => [0.1, 0.2, 0.3]),
      );
    WorkerEmbedderMock.mockImplementation(function () {
      return {
        init: vi.fn().mockResolvedValue(undefined),
        embed: embedMock,
        dimension: () => 3,
        dispose: vi.fn().mockResolvedValue(undefined),
      };
    });

    const store = makeStore();
    const stage = new EmbedStage({
      config: { enabled: true, model: 'test-model' },
      store,
    });

    // 24 nodes → 3 batches of 8. Cancel after the first batch completes.
    for (let i = 0; i < 24; i++) stage.process(fileNode(`f${i}.ts`));

    let cancelled = false;
    await stage.settle(
      () => {
        cancelled = true; // fires after batch 1 persists
      },
      () => cancelled,
    );

    // Only batch 1 ran — inference and importVectors stopped after cancel.
    expect(embedMock).toHaveBeenCalledTimes(1);
    expect(store.importVectors).toHaveBeenCalledTimes(1);
    expect(stage.embeddedCount).toBe(8);
  });

  it('drops the post-cancel batch but persists pre-cancel batches', async () => {
    // Cancel lands during batch 2's inference: batch 2's vectors must never
    // reach the store, but batch 1 (embedded before cancel) must persist —
    // exactly what the old persist-per-batch code left behind on cancel.
    let cancelled = false;
    let embedCallCount = 0;
    const embedMock = vi.fn().mockImplementation(async (texts: string[]) => {
      embedCallCount++;
      if (embedCallCount === 2) cancelled = true;
      return texts.map(() => [0.1, 0.2, 0.3]);
    });
    WorkerEmbedderMock.mockImplementation(function () {
      return {
        init: vi.fn().mockResolvedValue(undefined),
        embed: embedMock,
        dimension: () => 3,
        dispose: vi.fn().mockResolvedValue(undefined),
      };
    });

    const store = makeStore();
    const stage = new EmbedStage({
      config: { enabled: true, model: 'test-model' },
      store,
    });
    for (let i = 0; i < 24; i++) stage.process(fileNode(`f${i}.ts`));

    await stage.settle(undefined, () => cancelled);

    expect(embedMock).toHaveBeenCalledTimes(2);
    expect(store.importVectors).toHaveBeenCalledTimes(1);
    const persisted = vi.mocked(store.importVectors!).mock.calls[0][0];
    expect(persisted.map((v) => v.id)).toEqual(
      Array.from({ length: 8 }, (_, i) => `f${i}.ts`),
    );
    expect(stage.embeddedCount).toBe(8);
  });

  it('skips the store write when cancellation lands during inference', async () => {
    let cancelled = false;
    WorkerEmbedderMock.mockImplementation(function () {
      return {
        init: vi.fn().mockResolvedValue(undefined),
        embed: vi.fn().mockImplementation(async (texts: string[]) => {
          cancelled = true; // cancel arrives mid-inference
          return texts.map(() => [0.1, 0.2, 0.3]);
        }),
        dimension: () => 3,
        dispose: vi.fn().mockResolvedValue(undefined),
      };
    });

    const store = makeStore();
    const stage = new EmbedStage({
      config: { enabled: true, model: 'test-model' },
      store,
    });
    for (let i = 0; i < 8; i++) stage.process(fileNode(`f${i}.ts`));

    await stage.settle(undefined, () => cancelled);

    expect(store.importVectors).not.toHaveBeenCalled();
    expect(stage.embeddedCount).toBe(0);
  });
});

describe('EmbedStage persistence batching', () => {
  let consoleErrorSpy: ReturnType<typeof vi.spyOn>;
  let WorkerEmbedderMock: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const mod =
      await import('../../../runner/browser/enricher/embedder/workerEmbedder');
    WorkerEmbedderMock = vi.mocked(mod.WorkerEmbedder);
    WorkerEmbedderMock.mockReset();
    WorkerEmbedderMock.mockImplementation(function () {
      return {
        init: vi.fn().mockResolvedValue(undefined),
        embed: vi
          .fn()
          .mockImplementation(async (texts: string[]) =>
            texts.map(() => [0.1, 0.2, 0.3]),
          ),
        dimension: () => 3,
        dispose: vi.fn().mockResolvedValue(undefined),
      };
    });
  });

  afterEach(() => {
    consoleErrorSpy.mockRestore();
  });

  const makeStage = (store: GraphStore) =>
    new EmbedStage({ config: { enabled: true, model: 'test-model' }, store });

  it('keeps inference batches at 8 but persists every ~500 vectors plus a final drain', async () => {
    const store = makeStore();
    const stage = makeStage(store);
    const N = 1010; // 127 inference batches (126×8 + 2)
    for (let i = 0; i < N; i++) stage.process(fileNode(`f${i}.ts`));

    const progress: number[] = [];
    await stage.settle((embedded) => progress.push(embedded));

    // Inference cadence unchanged: batches of exactly 8 (last one 2).
    const embedder = WorkerEmbedderMock.mock.results[0].value as {
      embed: ReturnType<typeof vi.fn>;
    };
    const batchSizes = embedder.embed.mock.calls.map(
      (c: [string[]]) => c[0].length,
    );
    expect(batchSizes).toHaveLength(127);
    expect(batchSizes.slice(0, 126)).toEqual(new Array(126).fill(8));
    expect(batchSizes[126]).toBe(2);

    // Persistence cadence: drain at ≥500 (after batch 63 → 504, after
    // batch 126 → another 504), then the final drain flushes the tail.
    const importCalls = vi.mocked(store.importVectors!).mock.calls;
    expect(importCalls.map((c) => c[0].length)).toEqual([504, 504, 2]);

    // All vectors persisted exactly once, in file order.
    const persistedIds = importCalls.flatMap((c) => c[0].map((v) => v.id));
    expect(persistedIds).toEqual(
      Array.from({ length: N }, (_, i) => `f${i}.ts`),
    );
    expect(stage.embeddedCount).toBe(N);

    // Progress reporting matches the old persist-per-batch cadence:
    // one callback per inference batch, counting embedded-so-far.
    expect(progress).toEqual(
      Array.from({ length: 127 }, (_, k) => Math.min((k + 1) * 8, N)),
    );
  });

  it('final drain persists a sub-threshold remainder', async () => {
    const store = makeStore();
    const stage = makeStage(store);
    for (let i = 0; i < 12; i++) stage.process(fileNode(`f${i}.ts`));

    await stage.settle();

    expect(store.importVectors).toHaveBeenCalledTimes(1);
    const persisted = vi.mocked(store.importVectors!).mock.calls[0][0];
    expect(persisted.map((v) => v.id)).toEqual(
      Array.from({ length: 12 }, (_, i) => `f${i}.ts`),
    );
    expect(stage.embeddedCount).toBe(12);
  });

  it('logs and drops the batch when the drain itself fails', async () => {
    const store = makeStore();
    vi.mocked(store.importVectors!).mockRejectedValue(new Error('copy died'));
    const stage = makeStage(store);
    for (let i = 0; i < 16; i++) stage.process(fileNode(`f${i}.ts`));

    // Non-fatal, same contract as the old per-batch persist failure.
    await expect(stage.settle()).resolves.toBeUndefined();

    expect(consoleErrorSpy).toHaveBeenCalledWith(
      expect.stringContaining('[EmbedStage] importVectors failed'),
      expect.any(Error),
    );
    // Nothing counted as embedded — the counter tracks persisted vectors.
    expect(stage.embeddedCount).toBe(0);
  });
});
