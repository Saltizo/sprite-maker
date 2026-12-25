/**
 * Sprite list (SPEC §3 left pane): windowed (virtualized) rendering over
 * the sprite entries — fixed row height, scroll slicing, no dependencies.
 * Each row shows a thumbnail, the folder-prefixed name, source → trimmed
 * pixel sizes, an include/exclude toggle, and a status badge.
 *
 * Hover state is shared with the atlas canvas (cross-highlighting): rows
 * and canvas frames read/write the same `ui.hoverId`.
 */

import { useEffect, useRef, useState } from 'react';
import { useAppState } from '../app/state/hooks';
import type { SpriteEntry } from '../app/state/types';
import type { PackAtlasSpriteResult } from '../core/pack-client';

/** Fixed row height in px — the virtualization window depends on it. */
const ROW_HEIGHT = 64;
/** Extra rows rendered above/below the viewport (smooth scrolling). */
const OVERSCAN = 6;

export function SpriteList() {
  const { state, actions } = useAppState();
  const entries = state.sprites;
  const scrollRef = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(0);
  const lastScrolledFor = useRef<string | null>(null);

  // Track the viewport height so the window size is exact.
  useEffect(() => {
    const node = scrollRef.current;
    if (!node) return undefined;
    const update = () => setViewportHeight(node.clientHeight);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  const trimmedByName = new Map<string, PackAtlasSpriteResult>();
  if (state.pack.output) {
    for (const sprite of state.pack.output.sprites) trimmedByName.set(sprite.name, sprite);
  }

  // Scroll the hovered row into view when the hover originates from the
  // canvas (rows hovered by pointer are already visible; the guard below
  // prevents scroll loops).
  const hoverId = state.ui.hoverId;
  useEffect(() => {
    const node = scrollRef.current;
    if (!node || !hoverId || lastScrolledFor.current === hoverId) return;
    const index = entries.findIndex((entry) => entry.id === hoverId);
    if (index < 0) return;
    lastScrolledFor.current = hoverId;
    const top = index * ROW_HEIGHT;
    const bottom = top + ROW_HEIGHT;
    if (top < node.scrollTop) node.scrollTo({ top: Math.max(0, top - ROW_HEIGHT) });
    else if (bottom > node.scrollTop + node.clientHeight) {
      node.scrollTo({ top: bottom - node.clientHeight + ROW_HEIGHT });
    }
  }, [hoverId, entries]);

  const totalHeight = entries.length * ROW_HEIGHT;
  const first = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN);
  const last = Math.min(entries.length, Math.ceil((scrollTop + viewportHeight) / ROW_HEIGHT) + OVERSCAN);
  const visible = entries.slice(first, last);

  const errorCount = entries.filter((entry) => entry.status === 'error').length;
  const includedCount = entries.filter((entry) => entry.included && entry.status !== 'error').length;
  // Select-all/none (SPEC §3): the control tracks the packable rows — error
  // rows carry no decoded pixels and keep their disabled checkbox.
  const packableCount = entries.length - errorCount;
  const allIncluded = packableCount > 0 && includedCount === packableCount;

  return (
    <section className="pane pane-list" aria-label="Sprite list">
      <div className="pane-header">
        <h2>Sprites</h2>
        {entries.length > 0 && (
          <div className="pane-header-actions">
            <span className="pane-meta">
              {includedCount}/{entries.length} included
              {errorCount > 0 ? ` · ${errorCount} error${errorCount === 1 ? '' : 's'}` : ''}
            </span>
            {packableCount > 0 && (
              <button
                type="button"
                className="btn btn-small select-toggle"
                data-testid="toggle-select-all"
                aria-label={allIncluded ? 'Deselect all sprites' : 'Select all sprites'}
                title={
                  allIncluded
                    ? 'Exclude every sprite from the atlas'
                    : 'Include every sprite in the atlas'
                }
                onClick={() => actions.setAllIncluded(!allIncluded)}
              >
                {allIncluded ? 'Select none' : 'Select all'}
              </button>
            )}
          </div>
        )}
      </div>

      {entries.length === 0 ? (
        <div className="list-empty" data-testid="empty-state">
          <p className="list-empty-title">No sprites yet</p>
          <p className="list-empty-drop">
            Drop images, a folder, or a ZIP anywhere in the window — or use Import.
          </p>
          <p className="list-empty-hint">
            PNG, JPEG, WebP, GIF, BMP, SVG or AVIF. Everything packs locally in
            your browser — nothing is uploaded.
          </p>
        </div>
      ) : (
        <div
          className="list-scroll"
          ref={scrollRef}
          onScroll={(event) => setScrollTop(event.currentTarget.scrollTop)}
        >
          <div className="list-spacer" style={{ height: `${totalHeight}px` }}>
            <div
              className="list-window"
              style={{ transform: `translateY(${first * ROW_HEIGHT}px)` }}
              role="list"
              aria-label={`${entries.length} sprites`}
            >
              {visible.map((entry, index) => (
                <SpriteRow
                  key={entry.id}
                  entry={entry}
                  packed={trimmedByName.get(entry.id)}
                  selected={state.ui.selectedId === entry.id}
                  hovered={state.ui.hoverId === entry.id}
                  rowIndex={first + index}
                  onToggle={actions.toggleInclude}
                  onHover={actions.hover}
                  onSelect={actions.select}
                />
              ))}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

interface SpriteRowProps {
  entry: SpriteEntry;
  packed?: PackAtlasSpriteResult;
  selected: boolean;
  hovered: boolean;
  rowIndex: number;
  onToggle: (id: string) => void;
  onHover: (id: string | null) => void;
  onSelect: (id: string | null) => void;
}

/** One virtualized row. Memo-free on purpose: rows are cheap and the list
 * is windowed, so re-rendering ~20 rows per frame is fine. */
function SpriteRow({
  entry,
  packed,
  selected,
  hovered,
  rowIndex,
  onToggle,
  onHover,
  onSelect,
}: SpriteRowProps) {
  const trimmed = packed?.trim;
  const sizes = entry.width
    ? trimmed && trimmed.trimmed
      ? `${entry.width}×${entry.height} → ${trimmed.rect.w}×${trimmed.rect.h}`
      : `${entry.width}×${entry.height}`
    : '—';

  return (
    <div
      role="listitem"
      className={`sprite-row${selected ? ' is-selected' : ''}${hovered ? ' is-hovered' : ''}${
        entry.status === 'error' ? ' has-error' : ''
      }`}
      style={{ top: `${rowIndex * ROW_HEIGHT}px`, height: `${ROW_HEIGHT}px` }}
      tabIndex={0}
      aria-label={`${entry.name}, ${sizes}, ${entry.status}`}
      onClick={() => onSelect(entry.id)}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          onSelect(entry.id);
        }
      }}
      onPointerEnter={() => onHover(entry.id)}
      onPointerLeave={() => onHover(null)}
      onFocus={() => onHover(entry.id)}
      onBlur={() => onHover(null)}
    >
      <label className="sprite-include" onClick={(event) => event.stopPropagation()}>
        <input
          type="checkbox"
          checked={entry.included}
          disabled={entry.status === 'error'}
          aria-label={`Include ${entry.name} in the atlas`}
          onChange={() => onToggle(entry.id)}
        />
      </label>

      <span className="sprite-thumb" aria-hidden="true">
        {entry.thumbnail ? (
          <img src={entry.thumbnail} alt="" width={44} height={44} />
        ) : (
          <span className="sprite-thumb-placeholder">?</span>
        )}
      </span>

      <span className="sprite-text">
        <span className="sprite-name" title={entry.relativePath}>
          {entry.name}
        </span>
        <span className="sprite-sizes">
          {sizes}
          {entry.status === 'error' && entry.errorMessage ? ` — ${entry.errorMessage}` : ''}
        </span>
      </span>

      <span className={`status-badge status-${entry.status}`} title={entry.errorMessage}>
        {entry.status === 'ok' && 'ok'}
        {entry.status === 'trimmed' && 'trimmed'}
        {entry.status === 'decoding' && '…'}
        {entry.status === 'error' && 'error'}
      </span>
    </div>
  );
}