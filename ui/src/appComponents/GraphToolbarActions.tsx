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

import type { JobState } from '../job';
import { HelpMenuButton } from './HelpMenuButton';
import ModeToggle from './ModeToggle';

const FilterIcon = () => (
  <svg
    width="18"
    height="18"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.8"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3" />
  </svg>
);

const CompassIcon = () => (
  <svg
    width="18"
    height="18"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.8"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <circle cx="12" cy="12" r="10" />
    <polygon points="16.24 7.76 14.12 14.12 7.76 16.24 9.88 9.88 16.24 7.76" />
  </svg>
);

const InfoIcon = () => (
  <svg
    width="18"
    height="18"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.8"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <circle cx="12" cy="12" r="10" />
    <line x1="12" y1="16" x2="12" y2="12" />
    <line x1="12" y1="8" x2="12.01" y2="8" />
  </svg>
);

const ExportIcon = () => (
  <svg
    width="18"
    height="18"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.8"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
    <polyline points="7 10 12 15 17 10" />
    <line x1="12" y1="15" x2="12" y2="3" />
  </svg>
);

const SpinnerIcon = () => (
  <svg
    width="18"
    height="18"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.8"
    strokeLinecap="round"
    style={{ animation: 'spin 0.8s linear infinite' }}
  >
    <path d="M21 12a9 9 0 1 1-6.219-8.56" />
  </svg>
);

const SettingsIcon = () => (
  <svg
    width="18"
    height="18"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.8"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <circle cx="12" cy="12" r="3" />
    <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z" />
  </svg>
);

export const GitHubStarButton = () => (
  <a
    className="toolbar-btn github-star-btn"
    href="https://github.com/opentrace/opentrace"
    target="_blank"
    rel="noopener noreferrer"
    title="Star on GitHub"
    aria-label="Star on GitHub"
  >
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinejoin="round"
      aria-hidden
    >
      <polygon points="12 2.5 15 8.6 21.7 9.6 16.8 14.3 18 21 12 17.8 6 21 7.200 14.300 2.300 9.600 9 8.600" />
    </svg>
    <span className="ot-menu-label">Star on GitHub</span>
  </a>
);

/** Compact "Ask" button that stays in the top bar on phones and tablets, where
 *  the full action list is folded into the menu. */
export const MobileAskButton = ({
  active,
  onClick,
}: {
  active: boolean;
  onClick: () => void;
}) => (
  <button
    type="button"
    className="toolbar-pill toolbar-pill--cta toolbar-ask-mobile"
    onClick={onClick}
    aria-pressed={active}
  >
    Ask
  </button>
);

interface VaultsButtonProps {
  active: boolean;
  onClick: () => void;
}

export const VaultsButton = ({ active, onClick }: VaultsButtonProps) => (
  <button
    type="button"
    className={`toolbar-btn vaults-btn${active ? ' active' : ''}`}
    onClick={onClick}
    title={active ? 'Close vaults' : 'Manage knowledge vaults'}
    aria-pressed={active}
  >
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20" />
      <path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z" />
    </svg>
  </button>
);

interface GraphToolbarActionButtonsProps {
  /** Caller-supplied passthrough actions rendered before the built-in buttons. */
  toolbarActions?: React.ReactNode;
  // Job
  jobState: JobState;
  jobExpanded: boolean;
  // Add repo
  onAddRepoOpen: () => void;
  // Vaults (server mode only)
  isServerMode?: boolean;
  showVaults?: boolean;
  onToggleVaults?: () => void;
  // Export
  hasGraphData: boolean;
  canExport: boolean;
  exporting: boolean;
  onExportOpen: () => void;
  // Toggles
  showChat: boolean;
  onToggleChat: () => void;
  showHelp: boolean;
  onToggleHelp: () => void;
  showSettings: boolean;
  onToggleSettings: () => void;
}

export const GraphToolbarActionButtons = ({
  toolbarActions,
  jobState,
  jobExpanded,
  onAddRepoOpen,
  isServerMode,
  showVaults = false,
  onToggleVaults,
  hasGraphData,
  canExport,
  exporting,
  onExportOpen,
  showChat,
  onToggleChat,
  showHelp,
  onToggleHelp,
  showSettings,
  onToggleSettings,
}: GraphToolbarActionButtonsProps) => {
  // Running / enriching / persisted surface in the bottom-left
  // LiveIndexingPanel (the graph builds live behind it). The old
  // post-completion "Complete" pill was dropped — the finished graph on
  // screen IS the completion signal, and the pill just cluttered the
  // toolbar's top right.
  const jobInProgress =
    (jobState.status === 'running' || jobState.status === 'enriching') &&
    !jobExpanded;

  return (
    <>
      {toolbarActions}
      {hasGraphData && canExport && (
        <button
          className="toolbar-btn export-db-btn"
          title="Export database"
          disabled={exporting}
          onClick={onExportOpen}
        >
          {exporting ? <SpinnerIcon /> : <ExportIcon />}
          <span className="ot-menu-label">
            {exporting ? 'Exporting…' : 'Export'}
          </span>
        </button>
      )}
      {isServerMode && onToggleVaults && (
        <VaultsButton active={showVaults} onClick={onToggleVaults} />
      )}
      <ModeToggle />
      <HelpMenuButton showHelp={showHelp} onToggleHelp={onToggleHelp} />
      <button
        className={`toolbar-btn settings-toggle-btn ${showSettings ? 'active' : ''}`}
        onClick={onToggleSettings}
        title="Settings"
      >
        <SettingsIcon />
        <span className="ot-menu-label">Settings</span>
      </button>
      {!jobInProgress && (
        <button
          className="toolbar-pill add-repo-btn"
          onClick={onAddRepoOpen}
          title="Add Repository"
        >
          Add repository
        </button>
      )}
      <button
        className={`toolbar-pill toolbar-pill--cta chat-toggle-btn ${showChat ? 'active' : ''}`}
        onClick={onToggleChat}
        title="Ask about this codebase"
        aria-pressed={showChat}
        data-testid="chat-toggle-btn"
      >
        Ask
      </button>
    </>
  );
};

interface BuildMobilePanelTabsArgs {
  showDetails: boolean;
}

// eslint-disable-next-line react-refresh/only-export-components -- co-located helper for the toolbar's mobile panel tabs
export const buildMobilePanelTabs = ({
  showDetails,
}: BuildMobilePanelTabsArgs) => [
  { key: 'filters', label: 'Filters', icon: <FilterIcon /> },
  { key: 'discover', label: 'Discover', icon: <CompassIcon /> },
  {
    key: 'details',
    label: 'Details',
    visible: showDetails,
    icon: <InfoIcon />,
  },
];
