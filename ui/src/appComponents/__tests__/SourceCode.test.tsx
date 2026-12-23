// @vitest-environment jsdom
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

import React from 'react';
import { act, render } from '@testing-library/react';
import { themes } from 'prism-react-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import SourceCode from '../SourceCode';

const source = (n: number, name: string) =>
  Array.from({ length: n }, (_, i) => `const ${name}${i} = ${i};`).join('\n');
const view = (code: string) => (
  <SourceCode
    code={code}
    language="typescript"
    theme={themes.vsDark}
    firstLine={10}
  />
);
const lines = (el: HTMLElement) =>
  [...el.querySelectorAll('.source-line')].map((l) => l.textContent);
/** Each chunk schedules the next one, after React has committed it. */
const finish = () => {
  while (vi.getTimerCount() > 0) nextChunk();
};
const nextChunk = () => act(() => vi.advanceTimersToNextTimer());

describe('SourceCode', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('fills in a long file from the top, ending with every line', () => {
    const { container } = render(view(source(400, 'a')));
    expect(lines(container)).toHaveLength(150);
    finish();
    const all = lines(container);
    expect(all).toHaveLength(400);
    expect(all[0]).toBe('10const a0 = 0;');
    expect(all[399]).toBe('409const a399 = 399;');
  });

  it('starts over when other code comes in part-way', () => {
    const { container, rerender } = render(view(source(400, 'a')));
    nextChunk();
    expect(lines(container)).toHaveLength(300);
    rerender(view(source(200, 'b')));
    expect(lines(container)).toHaveLength(150);
    finish();
    expect(lines(container)).toHaveLength(200);
    expect(lines(container)[199]).toContain('b199');
  });
});
