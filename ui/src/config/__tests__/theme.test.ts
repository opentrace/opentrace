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

// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';

// theme.ts has side effects at import, so each test imports it fresh.
describe('theme config', () => {
  beforeEach(() => {
    vi.resetModules();
    localStorage.clear();
    delete document.documentElement.dataset.theme;
    delete document.documentElement.dataset.mode;
  });

  it('applies the single theme and dark mode by default', async () => {
    await import('../theme');
    expect(document.documentElement.dataset.theme).toBe('opentrace');
    expect(document.documentElement.dataset.mode).toBe('dark');
  });

  it('ignores and clears a theme saved by the old picker', async () => {
    localStorage.setItem('ot_theme', 'emerald');
    await import('../theme');
    expect(document.documentElement.dataset.theme).toBe('opentrace');
    expect(localStorage.getItem('ot_theme')).toBeNull();
  });

  it('restores a saved light mode', async () => {
    localStorage.setItem('ot_mode', 'light');
    const { loadMode } = await import('../theme');
    expect(loadMode()).toBe('light');
    expect(document.documentElement.dataset.mode).toBe('light');
  });

  it('falls back to dark for an unknown saved mode', async () => {
    localStorage.setItem('ot_mode', 'sepia');
    const { loadMode } = await import('../theme');
    expect(loadMode()).toBe('dark');
  });

  it('applyMode sets and persists the mode', async () => {
    const { applyMode } = await import('../theme');
    applyMode('light');
    expect(document.documentElement.dataset.mode).toBe('light');
    expect(localStorage.getItem('ot_mode')).toBe('light');
  });
});
