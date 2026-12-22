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

import type { GraphCanvasHandle } from '@opentrace/components';
import {
  type Dispatch,
  type ReactNode,
  type RefObject,
  type SetStateAction,
  useEffect,
  useRef,
  useState,
} from 'react';

type LayoutMode = 'spread' | 'compact' | 'tree' | 'onion';

// The manual layout toggle cycles these three; 'onion' is a preset-only view.
const LAYOUT_CYCLE: LayoutMode[] = ['tree', 'spread', 'compact'];

const FullscreenEnterIcon = () => (
  <>
    <polyline points="3 8 3 3 8 3" />
    <polyline points="16 3 21 3 21 8" />
    <polyline points="21 16 21 21 16 21" />
    <polyline points="8 21 3 21 3 16" />
  </>
);

const FullscreenExitIcon = () => (
  <>
    <polyline points="4 14 4 20 10 20" />
    <polyline points="20 10 20 4 14 4" />
  </>
);

const SearchIcon = ({ withCross }: { withCross: boolean }) => (
  <svg
    width="16"
    height="16"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <circle cx="11" cy="11" r="8" />
    <line x1="21" y1="21" x2="16.65" y2="16.65" />
    {withCross && (
      <>
        <line x1="11" y1="8" x2="11" y2="14" />
        <line x1="8" y1="11" x2="14" y2="11" />
      </>
    )}
  </svg>
);

const PlusIcon = () => (
  <svg
    width="16"
    height="16"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <line x1="12" y1="5" x2="12" y2="19" />
    <line x1="5" y1="12" x2="19" y2="12" />
  </svg>
);

const MinusIcon = () => (
  <svg
    width="16"
    height="16"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <line x1="5" y1="12" x2="19" y2="12" />
  </svg>
);

const ZoomToFitIcon = () => (
  <svg
    width="16"
    height="16"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <polyline points="15 3 21 3 21 9" />
    <polyline points="9 21 3 21 3 15" />
    <line x1="21" y1="3" x2="14" y2="10" />
    <line x1="3" y1="21" x2="10" y2="14" />
  </svg>
);

const MoreIcon = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor">
    <circle cx="5" cy="12" r="1.8" />
    <circle cx="12" cy="12" r="1.8" />
    <circle cx="19" cy="12" r="1.8" />
  </svg>
);

const PhysicsIcon = () => (
  <svg
    width="16"
    height="16"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <line x1="4" y1="21" x2="4" y2="14" />
    <line x1="4" y1="10" x2="4" y2="3" />
    <line x1="12" y1="21" x2="12" y2="12" />
    <line x1="12" y1="8" x2="12" y2="3" />
    <line x1="20" y1="21" x2="20" y2="16" />
    <line x1="20" y1="12" x2="20" y2="3" />
    <line x1="1" y1="14" x2="7" y2="14" />
    <line x1="9" y1="8" x2="15" y2="8" />
    <line x1="17" y1="16" x2="23" y2="16" />
  </svg>
);

const LayoutIcon = ({ compact }: { compact: boolean }) => (
  <svg
    width="16"
    height="16"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    {compact ? (
      // Three tight clusters — visually distinct from Zoom-to-fit's
      // outward arrows (Fix #40).
      <>
        <circle cx="7" cy="7" r="2.2" />
        <circle cx="17" cy="7" r="2.2" />
        <circle cx="12" cy="17" r="2.2" />
      </>
    ) : (
      // Spread mode: ring of scattered points
      <>
        <circle cx="12" cy="12" r="9" />
        <circle cx="12" cy="6" r="1" fill="currentColor" />
        <circle cx="6" cy="14" r="1" fill="currentColor" />
        <circle cx="18" cy="14" r="1" fill="currentColor" />
      </>
    )}
  </svg>
);

const ResetIcon = () => (
  <svg
    width="16"
    height="16"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    {/* Circular refresh arrow — universally legible "reset" symbol. */}
    <path d="M21 12a9 9 0 1 1-3-6.7" />
    <polyline points="21 3 21 9 15 9" />
  </svg>
);

const BuildAnimIcon = () => (
  <svg
    width="16"
    height="16"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    {/* Three connected nodes "growing" out from a root — evokes the graph
        assembling itself. */}
    <circle cx="5" cy="19" r="2.2" />
    <circle cx="18" cy="14" r="2.2" />
    <circle cx="13" cy="5" r="2.2" />
    <line x1="6.8" y1="17.7" x2="11.6" y2="6.4" />
    <line x1="6.9" y1="18.4" x2="16" y2="14.6" />
  </svg>
);

const DimensionIcon = ({ is3d }: { is3d: boolean }) => (
  <svg
    width="16"
    height="16"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    {is3d ? (
      <path d="M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z" />
    ) : (
      <path d="M12 2l9 5v10l-9 5-9-5V7z M12 12l9-5 M12 12v10 M12 12L3 7" />
    )}
  </svg>
);

interface GraphControlsBarProps {
  canvasRef: RefObject<GraphCanvasHandle | null>;

  graphFullscreen?: boolean;
  onToggleGraphFullscreen?: () => void;

  zoomOnSelect: boolean;
  setZoomOnSelect: Dispatch<SetStateAction<boolean>>;

  showPhysicsPanel: boolean;
  setShowPhysicsPanel: Dispatch<SetStateAction<boolean>>;
  /** Optional ref attached to the physics-tuner button — paired with the
   *  panel ref by callers that close the panel on outside clicks. */
  physicsTriggerRef?: RefObject<HTMLButtonElement | null>;

  layoutMode: LayoutMode;
  setLayoutMode: Dispatch<SetStateAction<LayoutMode>>;

  mode3d: boolean;
  setMode3d: Dispatch<SetStateAction<boolean>>;

  /** When provided, renders a "Replay build animation" button that re-plays
   *  the graph assembling itself. Omitted by renderers that don't support it
   *  (Pixi), so the button only appears for the Three.js renderer. */
  onReplayBuild?: () => void;

  /** Override for the "Reset graph" button click. When provided, replaces
   *  the default behaviour (reheat physics + reset camera) with a full
   *  settings-and-state reset — used by callers that wire it to
   *  `settings.resetSettings`. */
  onResetGraph?: () => void;

  /** Called when the user hand-adjusts a persisted view setting (layout
   *  cycle, 2D/3D). Callers use it to drop the active-preset highlight —
   *  otherwise the stored preset re-applies on the next load and silently
   *  reverts the user's choice. */
  onUserAdjust?: () => void;
}

/** One row of the dock's "More" menu. `checked` renders a toggle state. */
const MenuRow = ({
  icon,
  label,
  checked,
  onClick,
}: {
  icon: ReactNode;
  label: string;
  checked?: boolean;
  onClick: () => void;
}) => (
  <button
    type="button"
    className="graph-menu-item"
    role={checked === undefined ? 'menuitem' : 'menuitemcheckbox'}
    aria-checked={checked}
    onClick={onClick}
  >
    {icon}
    <span>{label}</span>
    {checked && <span className="graph-menu-check" aria-hidden />}
  </button>
);

/** Zoom, fit and tuning controls, with the less common actions in a labelled
 *  menu. Rendered inside the graph dock. */
export const GraphControlsBar = ({
  canvasRef,
  graphFullscreen,
  onToggleGraphFullscreen,
  zoomOnSelect,
  setZoomOnSelect,
  showPhysicsPanel,
  setShowPhysicsPanel,
  physicsTriggerRef,
  layoutMode,
  setLayoutMode,
  mode3d,
  setMode3d,
  onReplayBuild,
  onResetGraph,
  onUserAdjust,
}: GraphControlsBarProps) => {
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (!menuRef.current?.contains(e.target as Node)) setMenuOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [menuOpen]);

  /** Run a menu action, then close the menu. */
  const run = (fn: () => void) => {
    fn();
    setMenuOpen(false);
  };

  const nextLayout =
    LAYOUT_CYCLE[(LAYOUT_CYCLE.indexOf(layoutMode) + 1) % LAYOUT_CYCLE.length];

  return (
    <div className="graph-controls">
      <button
        className="graph-control-btn graph-control-btn--wide-only"
        onClick={() => canvasRef.current?.zoomIn()}
        title="Zoom in"
        aria-label="Zoom in"
      >
        <PlusIcon />
      </button>
      <button
        className="graph-control-btn graph-control-btn--wide-only"
        onClick={() => canvasRef.current?.zoomOut()}
        title="Zoom out"
        aria-label="Zoom out"
      >
        <MinusIcon />
      </button>
      {onToggleGraphFullscreen ? (
        <button
          className="graph-control-btn"
          onClick={onToggleGraphFullscreen}
          title={graphFullscreen ? 'Exit fullscreen' : 'Fullscreen graph'}
          aria-label={graphFullscreen ? 'Exit fullscreen' : 'Fullscreen graph'}
        >
          <svg
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            {graphFullscreen ? <FullscreenExitIcon /> : <FullscreenEnterIcon />}
          </svg>
        </button>
      ) : (
        <button
          className="graph-control-btn"
          onClick={() => canvasRef.current?.resetCamera()}
          title="Zoom to fit"
          aria-label="Zoom to fit"
        >
          <ZoomToFitIcon />
        </button>
      )}
      <button
        ref={physicsTriggerRef}
        className={`graph-control-btn graph-control-btn--wide-only${showPhysicsPanel ? ' graph-control-btn--active' : ''}`}
        onClick={() => setShowPhysicsPanel((v) => !v)}
        title="Graph settings"
        aria-label="Graph settings"
        aria-expanded={showPhysicsPanel}
      >
        <PhysicsIcon />
      </button>

      <div className="graph-menu-wrap" ref={menuRef}>
        <button
          className={`graph-control-btn${menuOpen ? ' graph-control-btn--active' : ''}`}
          onClick={() => setMenuOpen((v) => !v)}
          title="More graph actions"
          aria-label="More graph actions"
          aria-haspopup="menu"
          aria-expanded={menuOpen}
        >
          <MoreIcon />
        </button>
        {menuOpen && (
          <div className="graph-menu" role="menu">
            {onToggleGraphFullscreen && (
              <>
                <MenuRow
                  icon={<ZoomToFitIcon />}
                  label="Zoom to fit"
                  onClick={() => run(() => canvasRef.current?.resetCamera())}
                />
                <MenuRow
                  icon={<PhysicsIcon />}
                  label="Graph settings"
                  onClick={() => run(() => setShowPhysicsPanel((v) => !v))}
                />
              </>
            )}
            <MenuRow
              icon={<DimensionIcon is3d={mode3d} />}
              label={mode3d ? 'Switch to 2D' : 'Switch to 3D'}
              onClick={() =>
                run(() => {
                  const next = !mode3d;
                  onUserAdjust?.();
                  setMode3d(next);
                  canvasRef.current?.set3DMode?.(next);
                })
              }
            />
            <MenuRow
              icon={<LayoutIcon compact={nextLayout === 'compact'} />}
              label={`Switch to ${nextLayout} layout`}
              onClick={() =>
                run(() => {
                  onUserAdjust?.();
                  setLayoutMode(nextLayout);
                  canvasRef.current?.setLayoutMode?.(nextLayout);
                })
              }
            />
            <MenuRow
              icon={<SearchIcon withCross />}
              label="Zoom to a node when selected"
              checked={zoomOnSelect}
              onClick={() => run(() => setZoomOnSelect((z) => !z))}
            />
            {onReplayBuild && (
              <MenuRow
                icon={<BuildAnimIcon />}
                label="Replay build animation"
                onClick={() => run(onReplayBuild)}
              />
            )}
            <MenuRow
              icon={<ResetIcon />}
              label="Reset graph"
              onClick={() =>
                run(() => {
                  if (onResetGraph) {
                    onResetGraph();
                  } else {
                    // Default: reheat physics so the layout reflows from current
                    // positions, then re-fit the view.
                    canvasRef.current?.reheat?.();
                    canvasRef.current?.resetCamera();
                  }
                })
              }
            />
          </div>
        )}
      </div>
    </div>
  );
};
