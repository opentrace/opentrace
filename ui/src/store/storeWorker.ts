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
 * Web Worker that hosts the LadybugGraphStore (Fix #56 / Plan D).
 *
 * The lbug-wasm engine already runs in its own internal worker, but every
 * piece of JS scaffolding around it — BM25 build, CSV string generation,
 * source deflate, Parquet read/write, row → DTO mapping — used to run on
 * the main thread and burst the indexing pause. Moving the whole store in
 * here keeps Pixi's ticker rendering smoothly during indexing.
 *
 * Protocol: every request from the main thread carries a numeric `seq`;
 * replies (including `progress` and `embed-request` callbacks) echo it so
 * the proxy can match them to pending Promises / installed callbacks. The
 * worker reaches the embedder by emitting `embed-request` back to main —
 * main owns the WorkerEmbedder and replies with `embed-reply`.
 */

import { LadybugGraphStore } from './ladybugStore';
import type { Embedder } from '../runner/browser/enricher/embedder/types';
import type { LbugEngine } from './lbugEngine';
import { packGraph, packedBuffers, type PackedGraph } from './graphTransfer';
import type { ImportBatchRequest, SourceFile } from './types';

type CallMessage = {
  seq: number;
  type: 'call';
  method: string;
  args: unknown[];
};
type SetEmbedderMessage = { type: 'set-embedder' };
type EmbedReplyMessage = {
  seq: number;
  type: 'embed-reply';
  vectors: number[][];
};
type EmbedErrorMessage = { seq: number; type: 'embed-error'; message: string };
type EngineReplyMessage = {
  seq: number;
  type: 'engine-reply';
  value: unknown;
};
type EngineErrorMessage = {
  seq: number;
  type: 'engine-error';
  message: string;
};

type InMessage =
  | CallMessage
  | SetEmbedderMessage
  | EmbedReplyMessage
  | EmbedErrorMessage
  | EngineReplyMessage
  | EngineErrorMessage;

type EngineMethod =
  | 'init'
  | 'query'
  | 'exec'
  | 'fsWrite'
  | 'fsUnlink'
  | 'close';

type OutMessage =
  | { seq: number; type: 'result'; value: unknown }
  | { seq: number; type: 'error'; message: string }
  | { seq: number; type: 'progress'; value: string }
  | { seq: number; type: 'embed-request'; texts: string[] }
  | {
      seq: number;
      type: 'engine-request';
      method: EngineMethod;
      args: unknown[];
    };

const post = (msg: OutMessage, transfer?: Transferable[]): void => {
  if (transfer && transfer.length > 0) {
    (self as unknown as Worker).postMessage(msg, transfer);
  } else {
    (self as unknown as Worker).postMessage(msg);
  }
};

// --- Engine shim ---
// The LadybugDB engine runs on the MAIN thread (so its internal worker is a
// top-level worker, never nested — see lbugEngine.ts). Each engine call posts
// an `engine-request` to main, which runs it against the real engine and
// replies `engine-reply` / `engine-error`. Mirrors the embedder shim below.
let nextEngineSeq = 1;
const pendingEngine = new Map<
  number,
  { resolve: (v: unknown) => void; reject: (err: Error) => void }
>();
function engineCall(
  method: EngineMethod,
  args: unknown[],
  transfer?: Transferable[],
): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const seq = nextEngineSeq++;
    pendingEngine.set(seq, { resolve, reject });
    post({ seq, type: 'engine-request', method, args }, transfer);
  });
}
const engineShim: LbugEngine = {
  init: () => engineCall('init', []) as Promise<void>,
  query: (cypher) =>
    engineCall('query', [cypher]) as Promise<Record<string, unknown>[]>,
  exec: (cypher) => engineCall('exec', [cypher]) as Promise<void>,
  // Transfer the CSV buffer zero-copy to main; the caller (flush/import) hands
  // off a freshly-encoded array it never reads again.
  fsWrite: (path, data) =>
    engineCall('fsWrite', [path, data], [data.buffer]) as Promise<void>,
  fsUnlink: (path) => engineCall('fsUnlink', [path]) as Promise<void>,
  close: () => engineCall('close', []) as Promise<void>,
};

const store = new LadybugGraphStore(engineShim);

// --- Embedder shim ---
// When the main-thread proxy calls setEmbedder(), we install this shim
// rather than a real embedder. embed() posts a request back to main; the
// proxy forwards it to the WorkerEmbedder and replies with embed-reply.
let nextEmbedSeq = 1;
const pendingEmbeds = new Map<
  number,
  { resolve: (v: number[][]) => void; reject: (err: Error) => void }
>();
const embedderShim: Embedder = {
  init: async () => {},
  embed: (texts) =>
    new Promise<number[][]>((resolve, reject) => {
      const seq = nextEmbedSeq++;
      pendingEmbeds.set(seq, { resolve, reject });
      post({ seq, type: 'embed-request', texts });
    }),
  dimension: () => 384,
  dispose: async () => {},
};

async function dispatch(msg: CallMessage): Promise<void> {
  const { seq, method, args } = msg;
  try {
    let value: unknown;
    const transfer: Transferable[] = [];
    switch (method) {
      case 'ensureReady':
        value = await store.ensureReady();
        break;
      case 'fetchGraph':
        value = packGraph(
          await store.fetchGraph(...(args as [string?, number?])),
        );
        transfer.push(...packedBuffers(value as PackedGraph));
        break;
      case 'fetchGraphSkeleton':
        value = await store.fetchGraphSkeleton(args[0] as string[]);
        break;
      case 'fetchGraphPage':
        value = await store.fetchGraphPage(
          args[0] as {
            type: string;
            offset: number;
            limit: number;
          },
        );
        break;
      case 'fetchStats':
        value = await store.fetchStats();
        break;
      case 'fetchMetadata':
        value = await store.fetchMetadata();
        break;
      case 'clearGraph':
        value = await store.clearGraph();
        break;
      case 'deleteRepo':
        value = await store.deleteRepo(args[0] as string);
        break;
      case 'setLimits':
        value = await store.setLimits(args[0] as number, args[1] as number);
        break;
      case 'setSkipSourceContent':
        value = await store.setSkipSourceContent(args[0] as boolean);
        break;
      case 'importBatch':
        value = await store.importBatch(args[0] as ImportBatchRequest);
        break;
      case 'flush':
        value = await store.flush();
        break;
      case 'importVectors':
        value = await store.importVectors(
          args[0] as { id: string; vec: number[] }[],
        );
        break;
      case 'importDatabase': {
        // args[1] is a boolean "wants progress" placeholder — the real
        // callback lives on main. Forward each progress message back over
        // the same seq the proxy is waiting on.
        const [data, wantsProgress] = args as [Uint8Array, boolean];
        const onProgress = wantsProgress
          ? (m: string) => post({ seq, type: 'progress', value: m })
          : undefined;
        value = await store.importDatabase(data, onProgress);
        break;
      }
      case 'exportDatabase':
        value = await store.exportDatabase(
          args[0] as { includeSource?: boolean; repoId?: string } | undefined,
        );
        break;
      case 'storeSource':
        store.storeSource(args[0] as SourceFile[]);
        value = undefined;
        break;
      case 'fetchSource':
        value = await store.fetchSource(
          ...(args as [string, number?, number?]),
        );
        break;
      case 'searchNodes':
        value = await store.searchNodes(
          ...(args as [string, number?, string[]?]),
        );
        break;
      case 'listNodes':
        value = await store.listNodes(
          ...(args as [string, number?, Record<string, string>?]),
        );
        break;
      case 'getNode':
        value = await store.getNode(args[0] as string);
        break;
      // Retrieval primitives — the dispatch half of WorkerGraphStore's
      // proxies. This switch is an allowlist, so a method missing here fails
      // at runtime with "unknown method" however well-typed the caller is.
      case 'search':
        value = await store.search(
          ...(args as [
            string,
            { limit?: number; nodeTypes?: string[]; vaultScope?: string }?,
          ]),
        );
        break;
      case 'overview':
        value = await store.overview(
          ...(args as [{ topN?: number; vaultScope?: string }?]),
        );
        break;
      case 'findPath':
        value = await store.findPath(
          ...(args as [string, string, number?, string[]?]),
        );
        break;
      case 'findOrphans':
        value = await store.findOrphans(
          ...(args as [
            string,
            string,
            ('incoming' | 'outgoing' | 'both')?,
            number?,
          ]),
        );
        break;
      case 'findViaRelationshipToType':
        value = await store.findViaRelationshipToType(
          ...(args as [string, string, string, number?]),
        );
        break;
      case 'countBy':
        value = await store.countBy(
          ...(args as [
            string,
            { parentId?: string; parentEdge?: string; maxHops?: number }?,
          ]),
        );
        break;
      case 'provenance':
        value = await store.provenance(args[0] as string);
        break;
      case 'grep':
        value = await store.grep(
          ...(args as [
            string,
            string,
            {
              fileFilter?: string;
              caseSensitive?: boolean;
              maxResults?: number;
            }?,
          ]),
        );
        break;
      case 'traverse':
        value = await store.traverse(
          ...(args as [
            string,
            ('outgoing' | 'incoming' | 'both')?,
            number?,
            string?,
          ]),
        );
        break;
      case 'grepSource':
        value = await store.grepSource(
          ...(args as [
            string,
            (
              | {
                  caseSensitive?: boolean;
                  maxResults?: number;
                  fileFilter?: string;
                }
              | undefined
            ),
          ]),
        );
        break;
      case 'dispose':
        value = await store.dispose();
        break;
      default:
        throw new Error(`unknown store method '${method}'`);
    }

    // Transfer Uint8Array buffers back zero-copy when the result is one.
    if (value instanceof Uint8Array) {
      transfer.push(value.buffer);
    }
    post({ seq, type: 'result', value }, transfer);
  } catch (err) {
    post({
      seq,
      type: 'error',
      message: err instanceof Error ? err.message : String(err),
    });
  }
}

self.onmessage = (e: MessageEvent<InMessage>) => {
  const msg = e.data;
  if (msg.type === 'call') {
    void dispatch(msg);
    return;
  }
  if (msg.type === 'set-embedder') {
    store.setEmbedder(embedderShim);
    return;
  }
  if (msg.type === 'embed-reply') {
    const p = pendingEmbeds.get(msg.seq);
    if (p) {
      pendingEmbeds.delete(msg.seq);
      p.resolve(msg.vectors);
    }
    return;
  }
  if (msg.type === 'embed-error') {
    const p = pendingEmbeds.get(msg.seq);
    if (p) {
      pendingEmbeds.delete(msg.seq);
      p.reject(new Error(msg.message));
    }
    return;
  }
  if (msg.type === 'engine-reply') {
    const p = pendingEngine.get(msg.seq);
    if (p) {
      pendingEngine.delete(msg.seq);
      p.resolve(msg.value);
    }
    return;
  }
  if (msg.type === 'engine-error') {
    const p = pendingEngine.get(msg.seq);
    if (p) {
      pendingEngine.delete(msg.seq);
      p.reject(new Error(msg.message));
    }
    return;
  }
};
