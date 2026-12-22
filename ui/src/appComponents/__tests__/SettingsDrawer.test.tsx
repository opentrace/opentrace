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
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, fireEvent, waitFor, cleanup } from '@testing-library/react';
import React from 'react';

afterEach(cleanup);

const mockStore = {
  clearGraph: vi.fn().mockResolvedValue(undefined),
  setLimits: vi.fn().mockResolvedValue(undefined),
};

vi.mock('../../store', () => ({
  useStore: () => ({ store: mockStore }),
}));

vi.mock('../../config/summarization', () => ({
  loadSummarizerStrategy: vi.fn(() => 'template'),
  saveSummarizerStrategy: vi.fn(),
  loadSummarizerLlmConfig: vi.fn(() => ({ url: '', model: '' })),
  saveSummarizerLlmConfig: vi.fn(),
}));

import SettingsDrawer from '../SettingsDrawer';
import { NO_GRAPH_LIMIT, loadGraphLimit } from '../../config/graphLimits';
import { saveSummarizerStrategy } from '../../config/summarization';

beforeEach(() => {
  vi.clearAllMocks();
});

function renderDrawer(overrides?: Record<string, unknown>) {
  const defaultProps = {
    onClose: vi.fn(),
    onGraphCleared: vi.fn(),
    onLimitsChanged: vi.fn(),
    ...overrides,
  };
  return render(React.createElement(SettingsDrawer, defaultProps));
}

describe('SettingsDrawer', () => {
  it('renders settings sections', () => {
    const { getByText } = renderDrawer();
    expect(getByText('Settings')).toBeDefined();
    expect(getByText('Summarization')).toBeDefined();
    expect(getByText('Clear Database')).toBeDefined();
  });

  it('clear graph shows confirmation on first click', () => {
    const { getByText, queryByText } = renderDrawer();
    expect(queryByText('Are you sure?')).toBeNull();
    fireEvent.click(getByText('Clear Database'));
    expect(getByText('Are you sure?')).toBeDefined();
  });

  it('strategy selector persists choice', () => {
    const { getByText } = renderDrawer();
    fireEvent.click(getByText('Disabled'));
    expect(saveSummarizerStrategy).toHaveBeenCalledWith('none');
  });

  it('strategy selector switches to ML', () => {
    const { getByText } = renderDrawer();
    fireEvent.click(getByText('ML Model'));
    expect(saveSummarizerStrategy).toHaveBeenCalledWith('ml');
  });

  it('close button fires onClose', () => {
    const onClose = vi.fn();
    const { container } = renderDrawer({ onClose });
    const closeBtn = container.querySelector('.close-btn')!;
    fireEvent.click(closeBtn);
    expect(onClose).toHaveBeenCalled();
  });

  it('confirm clear calls store.clearGraph and fires onGraphCleared', async () => {
    const onGraphCleared = vi.fn();
    const { getByText } = renderDrawer({ onGraphCleared });

    fireEvent.click(getByText('Clear Database'));
    fireEvent.click(getByText('Yes, clear everything'));

    await waitFor(() => {
      expect(mockStore.clearGraph).toHaveBeenCalled();
      expect(onGraphCleared).toHaveBeenCalled();
    });
  });

  it('has no graph limit until one is set, and clearing it removes it again', async () => {
    localStorage.clear();
    const { getByLabelText, getByText } = renderDrawer();
    const nodes = getByLabelText('Max nodes') as HTMLInputElement;
    expect(nodes.value).toBe('');

    fireEvent.change(nodes, { target: { value: '2000' } });
    fireEvent.click(getByText('Update'));
    await waitFor(() =>
      expect(mockStore.setLimits).toHaveBeenLastCalledWith(
        2000,
        NO_GRAPH_LIMIT,
      ),
    );
    expect(loadGraphLimit('nodes')).toBe(2000);

    fireEvent.change(nodes, { target: { value: '' } });
    fireEvent.click(getByText('Update'));
    await waitFor(() =>
      expect(mockStore.setLimits).toHaveBeenLastCalledWith(
        NO_GRAPH_LIMIT,
        NO_GRAPH_LIMIT,
      ),
    );
    expect(loadGraphLimit('nodes')).toBe(NO_GRAPH_LIMIT);
  });
});
