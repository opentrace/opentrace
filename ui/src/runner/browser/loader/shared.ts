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
 * Shared types and helpers for repo loaders.
 *
 * Extracted from github.ts / gitlab.ts to eliminate duplication.
 * Both zipball and tree-API loaders use these for filtering, zip
 * extraction, and bounded-concurrency fetching.
 */

import {
  BINARY_EXTENSIONS,
  EXCLUDED_DIRS,
  IMAGE_EXTENSIONS,
  MAX_FILE_SIZE,
} from './constants';
import { unzipSync } from 'fflate';
import type { RepoFile } from '../types';

// --- Progress reporting ---

export interface FetchProgress {
  phase: 'tree' | 'download' | 'blobs';
  current: number;
  total: number;
  fileName?: string;
}

// --- Fetch options for URL-based loaders (GitHub / GitLab) ---

export interface UrlLoaderOptions {
  token?: string;
  ref?: string;
  signal?: AbortSignal;
  onProgress?: (progress: FetchProgress) => void;
}

// --- Shared constants ---

/** Max concurrent blob fetches to avoid rate-limiting / socket exhaustion. */
export const BLOB_CONCURRENCY = 10;

// --- Shared helpers ---

/** Check if any directory segment in a path is in the exclusion set. */
export function isExcludedDir(parts: string[]): boolean {
  for (let i = 0; i < parts.length - 1; i++) {
    if (EXCLUDED_DIRS.has(parts[i])) return true;
  }
  return false;
}

/** Detect the top-level prefix directory inside a zip archive. */
export function detectZipPrefix(entries: Record<string, Uint8Array>): string {
  const firstPath = Object.keys(entries)[0];
  if (!firstPath) return '';
  const slashIdx = firstPath.indexOf('/');
  return slashIdx >= 0 ? firstPath.slice(0, slashIdx + 1) : '';
}

/**
 * Detect binary content by scanning for null bytes in the first 8 KiB.
 * This is the same heuristic git uses for binary detection.
 */
export function isBinaryData(data: Uint8Array): boolean {
  const limit = Math.min(data.length, 8192);
  for (let i = 0; i < limit; i++) {
    if (data[i] === 0) return true;
  }
  return false;
}

/**
 * Convert a Uint8Array to a base64 string.
 * Processes in chunks to avoid call-stack overflow with large arrays.
 */
function uint8ToBase64(data: Uint8Array): string {
  const CHUNK = 0x8000; // 32 KiB — safe for String.fromCharCode.apply
  let binary = '';
  for (let i = 0; i < data.length; i += CHUNK) {
    binary += String.fromCharCode.apply(
      null,
      data.subarray(i, i + CHUNK) as unknown as number[],
    );
  }
  return btoa(binary);
}

/**
 * Extract RepoFile entries from unzipped archive entries.
 *
 * Strips the top-level prefix directory (e.g. "owner-repo-sha/"),
 * filters out excluded dirs and oversized files, and decodes content.
 * Image files are base64-encoded and flagged as binary.
 */
export function extractFilesFromZip(
  entries: Record<string, Uint8Array>,
  onProgress?: (progress: FetchProgress) => void,
): RepoFile[] {
  const paths = Object.keys(entries);
  const files: RepoFile[] = [];
  addFilesFromEntries(files, entries, {
    prefix: detectZipPrefix(entries),
    total: paths.filter((p) => !p.endsWith('/')).length,
    onProgress,
  });
  return files;
}

/** Inflated bytes held at once while unpacking an archive. */
const UNZIP_BATCH_BYTES = 16 * 1024 * 1024;

/**
 * Unpack a repo archive into {@link RepoFile}s, a few megabytes at a time.
 *
 * Inflating the whole archive first (as `unzipSync(data)` does) holds every
 * byte of the repo, including files that are thrown away, next to the zip and
 * the decoded text. On a large repo that alone is enough to kill a phone tab.
 */
export async function extractFilesFromArchive(
  data: Uint8Array,
  onProgress?: (progress: FetchProgress) => void,
): Promise<RepoFile[]> {
  // First pass reads only the directory: what's in there, and what we want.
  let prefix: string | undefined;
  let total = 0;
  let batchBytes = 0;
  const batches: Set<string>[] = [];
  unzipSync(data, {
    filter: ({ name, originalSize }) => {
      prefix ??= detectZipPrefix({ [name]: data });
      if (!name.endsWith('/')) total++;
      const relPath = name.slice(prefix.length);
      if (originalSize > MAX_FILE_SIZE || !isWantedPath(relPath)) return false;
      if (
        batches.length === 0 ||
        batchBytes + originalSize > UNZIP_BATCH_BYTES
      ) {
        batches.push(new Set());
        batchBytes = 0;
      }
      batches[batches.length - 1].add(name);
      batchBytes += originalSize;
      return false;
    },
  });

  const files: RepoFile[] = [];
  for (const batch of batches) {
    const entries = unzipSync(data, { filter: ({ name }) => batch.has(name) });
    addFilesFromEntries(files, entries, {
      prefix: prefix ?? '',
      total,
      onProgress,
    });
    // Let the page paint, and the previous batch be collected.
    await new Promise((r) => setTimeout(r, 0));
  }
  return files;
}

function extensionOf(path: string): string {
  const dotIdx = path.lastIndexOf('.');
  return dotIdx >= 0 ? path.slice(dotIdx).toLowerCase() : '';
}

function isImageExtension(ext: string): boolean {
  return IMAGE_EXTENSIONS.has(ext) && ext !== '.svg';
}

/** Whether a repo-relative path is a file we keep, judging by its name. */
function isWantedPath(relPath: string): boolean {
  if (!relPath || relPath.endsWith('/')) return false;
  if (isExcludedDir(relPath.split('/'))) return false;
  const ext = extensionOf(relPath);
  return isImageExtension(ext) || !BINARY_EXTENSIONS.has(ext);
}

/** Decode the wanted entries and append them to `files`. */
function addFilesFromEntries(
  files: RepoFile[],
  entries: Record<string, Uint8Array>,
  opts: {
    prefix: string;
    total: number;
    onProgress?: (progress: FetchProgress) => void;
  },
): void {
  for (const [fullPath, raw] of Object.entries(entries)) {
    const relPath = fullPath.slice(opts.prefix.length);
    if (raw.length > MAX_FILE_SIZE || !isWantedPath(relPath)) continue;
    const isImage = isImageExtension(extensionOf(relPath));

    if (isImage) {
      files.push({
        path: relPath,
        content: uint8ToBase64(raw),
        sha: '',
        size: raw.length,
        binary: true,
      });
    } else if (isBinaryData(raw)) {
      // Skip non-image binary files — they can't be parsed or displayed
      continue;
    } else {
      files.push({
        path: relPath,
        content: new TextDecoder().decode(raw),
        sha: '',
        size: raw.length,
      });
    }

    opts.onProgress?.({
      phase: 'blobs',
      current: files.length,
      total: opts.total,
      fileName: relPath,
    });
  }
}

/** Response from the archive resolve endpoint. */
interface ResolveResult {
  url: string;
  contentLength?: number;
  sha?: string;
  branch?: string;
  commitMessage?: string;
  authorName?: string;
  authorDate?: string;
}

/** Git metadata returned by the archive resolve endpoint. */
export interface ArchiveGitMeta {
  sha?: string;
  branch?: string;
  commitMessage?: string;
  authorName?: string;
  authorDate?: string;
}

/** Result of fetchResolvedArchive: zip bytes + optional git metadata. */
export interface ArchiveResult {
  data: Uint8Array;
  gitMeta: ArchiveGitMeta;
}

/**
 * Two-step archive fetch: resolve the download URL, then stream the zip
 * with progress reporting based on the known content length.
 */
export async function fetchResolvedArchive(
  resolveUrl: string,
  headers: Record<string, string>,
  signal: AbortSignal | undefined,
  onProgress?: (progress: FetchProgress) => void,
): Promise<ArchiveResult> {
  // Step 1: resolve → { url, contentLength, sha, branch, commitMessage, ... }
  const resolveRes = await fetch(resolveUrl, { headers, signal });
  if (!resolveRes.ok) {
    const text = await resolveRes.text();
    throw new Error(`Archive resolve error ${resolveRes.status}: ${text}`);
  }
  const resolved = (await resolveRes.json()) as ResolveResult;
  const { url, contentLength } = resolved;
  const gitMeta: ArchiveGitMeta = {
    sha: resolved.sha,
    branch: resolved.branch,
    commitMessage: resolved.commitMessage,
    authorName: resolved.authorName,
    authorDate: resolved.authorDate,
  };

  // Step 2: fetch the actual zip, streaming for progress
  const zipRes = await fetch(url, { headers, signal });
  if (!zipRes.ok) {
    const text = await zipRes.text();
    throw new Error(`Archive download error ${zipRes.status}: ${text}`);
  }

  const total = contentLength || 0;

  // If no ReadableStream body (unlikely in modern browsers), fall back
  if (!zipRes.body) {
    const buf = new Uint8Array(await zipRes.arrayBuffer());
    onProgress?.({ phase: 'download', current: buf.length, total: buf.length });
    return { data: buf, gitMeta };
  }

  // Stream with progress
  const reader = zipRes.body.getReader();
  // Write into one buffer of the announced size, so the archive isn't held
  // twice (chunks + joined copy). Grows if the size was missing or wrong.
  let buf = new Uint8Array(total || 1024 * 1024);
  let received = 0;

  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (received + value.length > buf.length) {
      const grown = new Uint8Array(
        Math.max(received + value.length, buf.length * 2),
      );
      grown.set(buf.subarray(0, received));
      buf = grown;
    }
    buf.set(value, received);
    received += value.length;
    onProgress?.({ phase: 'download', current: received, total });
  }

  return { data: buf.subarray(0, received), gitMeta };
}

/**
 * Run an async function over items with bounded concurrency.
 *
 * At most `concurrency` invocations of `fn` execute in parallel.
 * Resolves when all items have been processed.
 */
export async function runWithConcurrency<T>(
  items: T[],
  concurrency: number,
  fn: (item: T) => Promise<void>,
): Promise<void> {
  const queue = [...items];
  const active: Promise<void>[] = [];
  const errors: unknown[] = [];

  while (queue.length > 0 || active.length > 0) {
    while (active.length < concurrency && queue.length > 0) {
      const item = queue.shift()!;
      // Capture per-item failures instead of letting them reject the
      // Promise.race below (which would abandon the queue and leave the
      // other in-flight promises as unhandled rejections). Always remove
      // from `active` via finally so the loop can drain.
      const p: Promise<void> = fn(item)
        .catch((err) => {
          errors.push(err);
        })
        .finally(() => {
          const idx = active.indexOf(p);
          if (idx >= 0) active.splice(idx, 1);
        });
      active.push(p);
    }
    if (active.length > 0) {
      await Promise.race(active);
    }
  }

  // All items were attempted; surface failures once the queue is drained.
  if (errors.length > 0) {
    throw new AggregateError(
      errors,
      `runWithConcurrency: ${errors.length} of ${items.length} task(s) failed`,
    );
  }
}
