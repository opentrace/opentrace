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

import { describe, expect, it } from 'vitest';
import { buildCommunityNames } from '../communityColors';

const community = (names: string[]) => {
  const nodes = names.map((name, i) => ({
    id: `n${i}`,
    name,
    type: 'Function',
  }));
  return buildCommunityNames(
    Object.fromEntries(nodes.map((n) => [n.id, 0])),
    nodes,
  ).get(0);
};

describe('buildCommunityNames hub', () => {
  it('names a community after the name most others contain', () => {
    expect(community(['parseUser', 'User', 'loadUser', 'zed'])).toBe('User');
  });

  it('breaks ties by the shortest name', () => {
    expect(community(['alphaBeta', 'gamma', 'delta1'])).toBe('gamma');
  });

  it('stays fast on a community of tens of thousands', () => {
    const names = Array.from({ length: 40_000 }, (_, i) => `x${i}HandlerImpl`);
    names.push('Handler');
    const started = performance.now();
    expect(community(names)).toBe('Handler');
    // Comparing all pairs took about a minute; leave room for slow CI.
    expect(performance.now() - started).toBeLessThan(5_000);
  });
});
