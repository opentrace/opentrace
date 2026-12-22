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
 * Tracking of which links have already been handed to ThreeRenderer, so
 * incremental (non-liveGrow) updates can diff a full link list against what
 * the renderer holds. Endpoint-membership ("touches a new node") is NOT a
 * reliable new-link test: the pipeline's resolve stage emits CALLS/IMPORTS
 * edges between nodes that BOTH streamed in earlier batches (mirrors
 * useForceLayout3d's takeUnsentLinks, which solves the same problem for the
 * layout worker).
 */

import type { LinkCounter } from '../graph/edgeTable';
import { endpointId } from '../graph/layoutHelpers';
import type { GraphLink } from '../graph/types';
import type { AppendTracker } from './appendPrefix';

/** Return the links whose key is not yet in `sent`, recording them as sent.
 *  `sent` counts every copy of a link, but only the first copy is returned: the
 *  renderer keeps one edge per key anyway.
 *
 *  `tracker` (optional) enables the append fast path: when `links` provably
 *  extends the array processed by the previous call, the prefix is skipped —
 *  every call scans its whole region into `sent`, so all prefix keys are
 *  already there and re-scanning them can only produce skips. The per-link
 *  `sent.add` check is kept on the suffix, so even a key that re-appears is
 *  still deduped — the fast path only skips work, never changes the output.
 *  Callers must reset the tracker whenever `sent` is replaced/cleared, and
 *  must not share one tracker across different `sent` counters. */
export function takeUnsentRenderLinks(
  links: GraphLink[],
  sent: LinkCounter,
  tracker?: AppendTracker<GraphLink>,
): GraphLink[] {
  let start = 0;
  if (tracker) {
    const suffix = tracker.suffixStart(links);
    if (suffix > 0) start = suffix;
  }
  const out: GraphLink[] = [];
  for (let i = start; i < links.length; i++) {
    const link = links[i];
    const added = sent.add(
      endpointId(link.source),
      endpointId(link.target),
      link.label,
    );
    if (added === 1) out.push(link);
  }
  return out;
}
