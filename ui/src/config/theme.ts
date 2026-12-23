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

const THEME_KEY = 'ot_theme';
const MODE_KEY = 'ot_mode';

/** The app ships a single look (dark + light); see styles/theme.css. */
export const THEME = 'opentrace';

export type ThemeMode = 'light' | 'dark';

export function loadMode(): ThemeMode {
  return localStorage.getItem(MODE_KEY) === 'light' ? 'light' : 'dark';
}

/** Set the theme attribute and drop any choice saved by the old theme picker. */
export function applyTheme() {
  document.documentElement.dataset.theme = THEME;
  localStorage.removeItem(THEME_KEY);
}

export function applyMode(mode: ThemeMode) {
  document.documentElement.dataset.mode = mode;
  localStorage.setItem(MODE_KEY, mode);
}

// Apply theme + saved mode immediately on module load (before first paint)
applyTheme();
applyMode(loadMode());
