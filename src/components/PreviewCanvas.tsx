/**
 * Atlas preview (SPEC §3 center pane): renders the latest pack output on a
 * canvas with wheel zoom, drag pan, optional frame outlines/labels, and
 * hover cross-highlighting shared with the sprite list. Shows per-bin
 * stats (dimensions, occupancy %, raw memory), a worker-driven progress
 * bar during packing, and a text summary for screen readers.
 *
 * The canvas backing store is bounded by the container size (never by the
 * atlas size), so huge atlases are downscaled for display instead of
 * allocating enormous surfaces.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAppState } from '../app/state/hooks';
import { computeAtlasStats, formatBytes } from '../app/state/stats';
import type { PackAtlasOutput } from '../core/pack-client';

/** Minimum/maximum view zoom (content scale factor). */
const MIN_ZOOM = 0.05;
const MAX_ZOOM = 16;
/** Gap between bins when several atlases are laid out side by side. */
const BIN_GAP = 24;
/** Canvas pixel-ratio cap (retina sharpness without huge surfaces). */
const MAX_DPR = 2;

interface BinView {
  /** Atlas image for this bin (object URL + decoded element). */
  url: string;
  image: HTMLImageElement;
  /** Index of this bin in `output.atlases` / `output.pack.bins`. */
  binIndex: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

/** One decoded atlas image (object URL kept for revocation). */
interface AtlasImageEntry {
  url: string;
  image: HTMLImageElement;
}

interface ContentLayout {
  width: number;
  height: number;
  bins: BinView[];
}

export function PreviewCanvas() {
  const { state, actions } = useAppState();
  const output = state.pack.output;
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  const [containerSize, setContainerSize] = useState({ width: 0, height: 0 });
  const [view, setView] = useState({ zoom: 1, panX: 0, panY: 0 });
  const [isPanning, setIsPanning] = useState(false);
  /** Decoded atlas images mirrored into state for rendering (effects own the cache). */
  const [atlasImages, setAtlasImages] = useState<ReadonlyMap<string, AtlasImageEntry>>(new Map());
  /** Names whose `<img>` has fired `load` (layout only includes loaded bins). */
  const [loadedNames, setLoadedNames] = useState<ReadonlySet<string>>(new Set());
  const cacheRef = useRef<Map<string, AtlasImageEntry>>(new Map());
  const panDragRef = useRef<{ pointerId: number; lastX: number; lastY: number; moved: number } | null>(null);

  // Track container size (guarded: jsdom has no ResizeObserver).
  useEffect(() => {
    const node = containerRef.current;
    if (!node || typeof ResizeObserver === 'undefined') return undefined;
    const update = () => setContainerSize({ width: node.clientWidth, height: node.clientHeight });
    update();
    const observer = new ResizeObserver(update);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  // Decode atlas images whenever the pack output changes. Object URLs are
  // revoked when superseded so long sessions don't leak memory. All cache
  // mutation happens here (effects only); render reads the state mirror.
  useEffect(() => {
    const cache = cacheRef.current;
    const needed = new Set<string>();
    if (output) {
      for (const atlas of output.atlases) {
        needed.add(atlas.imageName);
        if (!cache.has(atlas.imageName)) {
          const url = URL.createObjectURL(atlas.image);
          const image = new Image();
          image.onload = () => {
            setLoadedNames((prev) => {
              const next = new Set(prev);
              next.add(atlas.imageName);
              return next;
            });
          };
          image.src = url;
          cache.set(atlas.imageName, { url, image });
        }
      }
    }
    let revoked = false;
    for (const [name, entry] of [...cache]) {
      if (!needed.has(name)) {
        URL.revokeObjectURL(entry.url);
        cache.delete(name);
        revoked = true;
      }
    }
    setAtlasImages(new Map(cache));
    if (revoked) {
      setLoadedNames((prev) => {
        const next = new Set<string>();
        for (const name of prev) if (cache.has(name)) next.add(name);
        return next;
      });
    }
  }, [output]);

  // Layout all bins side by side (content-tight extents), including only
  // bins whose image has decoded.
  const layout: ContentLayout | null = useMemo(() => {
    if (!output || output.atlases.length === 0) return null;
    const bins: BinView[] = [];
    let x = 0;
    let maxHeight = 0;
    output.atlases.forEach((atlas, binIndex) => {
      if (!loadedNames.has(atlas.imageName)) return;
      const entry = atlasImages.get(atlas.imageName);
      if (!entry) return;
      bins.push({
        url: entry.url,
        image: entry.image,
        binIndex,
        x,
        y: 0,
        width: atlas.width,
        height: atlas.height,
      });
      x += atlas.width + BIN_GAP;
      maxHeight = Math.max(maxHeight, atlas.height);
    });
    return bins.length > 0 ? { width: x - BIN_GAP, height: maxHeight, bins } : null;
  }, [output, atlasImages, loadedNames]);

  const stats = useMemo(() => (output ? computeAtlasStats(output) : null), [output]);

  // Fit-to-view whenever the content or container changes size.
  const fitView = useCallback(() => {
    const node = containerRef.current;
    if (!layout || !node || node.clientWidth === 0) return;
    const zoom = Math.min(
      (node.clientWidth - 32) / layout.width,
      (node.clientHeight - 32) / layout.height,
      1,
    );
    const clamped = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, zoom));
    setView({
      zoom: clamped,
      panX: (node.clientWidth - layout.width * clamped) / 2,
      panY: (node.clientHeight - layout.height * clamped) / 2,
    });
  }, [layout]);

  useEffect(() => {
    fitView();
  }, [fitView, containerSize]);

  // Wheel zoom around the cursor (non-passive so we can preventDefault).
  useEffect(() => {
    const node = containerRef.current;
    if (!node) return undefined;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const rect = node.getBoundingClientRect();
      const sx = event.clientX - rect.left;
      const sy = event.clientY - rect.top;
      setView((current) => {
        const factor = Math.exp(-event.deltaY * 0.0015);
        const zoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, current.zoom * factor));
        if (zoom === current.zoom) return current;
        // Keep the content point under the cursor stationary.
        const cx = (sx - current.panX) / current.zoom;
        const cy = (sy - current.panY) / current.zoom;
        return { zoom, panX: sx - cx * zoom, panY: sy - cy * zoom };
      });
    };
    node.addEventListener('wheel', onWheel, { passive: false });
    return () => node.removeEventListener('wheel', onWheel);
  }, []);

  // Drag pan + click-to-select.
  const onPointerDown = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    panDragRef.current = { pointerId: event.pointerId, lastX: event.clientX, lastY: event.clientY, moved: 0 };
    setIsPanning(true);
  };

  const onPointerMove = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const drag = panDragRef.current;
    if (drag && drag.pointerId === event.pointerId) {
      const dx = event.clientX - drag.lastX;
      const dy = event.clientY - drag.lastY;
      drag.lastX = event.clientX;
      drag.lastY = event.clientY;
      drag.moved += Math.abs(dx) + Math.abs(dy);
      setView((current) => ({ ...current, panX: current.panX + dx, panY: current.panY + dy }));
      return;
    }
    hoverHitTest(event);
  };

  const onPointerUp = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const drag = panDragRef.current;
    panDragRef.current = null;
    setIsPanning(false);
    if (!drag || drag.pointerId !== event.pointerId) return;
    if (drag.moved < 5) {
      // Treat as a click: select the frame under the cursor, if any.
      const hit = hitTest(event.clientX, event.clientY);
      actions.select(hit);
    }
  };

  const onPointerLeaveCanvas = () => {
    if (!panDragRef.current) actions.hover(null);
  };

  /** Content-space hit test: which sprite name is under the cursor? */
  const hitTest = (clientX: number, clientY: number): string | null => {
    const node = containerRef.current;
    if (!node || !layout || !output) return null;
    const rect = node.getBoundingClientRect();
    const cx = (clientX - rect.left - view.panX) / view.zoom;
    const cy = (clientY - rect.top - view.panY) / view.zoom;
    for (const bin of layout.bins) {
      if (cx < bin.x || cx > bin.x + bin.width || cy < bin.y || cy > bin.y + bin.height) continue;
      const placements = output.pack.bins[bin.binIndex]?.placements ?? [];
      for (const placement of placements) {
        if (
          cx >= bin.x + placement.x &&
          cx <= bin.x + placement.x + placement.width &&
          cy >= bin.y + placement.y &&
          cy <= bin.y + placement.y + placement.height
        ) {
          const sourceIndex = placement.sourceIndex;
          return sourceIndex === undefined ? null : (output.sprites[sourceIndex]?.name ?? null);
        }
      }
    }
    return null;
  };

  const hoverHitTest = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const hit = hitTest(event.clientX, event.clientY);
    actions.hover(hit);
  };

  // Draw.
  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = Math.min(MAX_DPR, window.devicePixelRatio || 1);
    const cssWidth = containerSize.width;
    const cssHeight = containerSize.height;
    const width = Math.max(1, Math.floor(cssWidth * dpr));
    const height = Math.max(1, Math.floor(cssHeight * dpr));
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssWidth, cssHeight);
    if (!layout || cssWidth === 0 || cssHeight === 0) return;

    ctx.imageSmoothingEnabled = false; // nearest-neighbour atlas pixels
    ctx.save();
    ctx.translate(view.panX, view.panY);
    ctx.scale(view.zoom, view.zoom);

    for (const bin of layout.bins) {
      ctx.drawImage(bin.image, bin.x, bin.y, bin.width, bin.height);
    }

    if (state.ui.overlays && output) {
      ctx.lineWidth = 1 / view.zoom; // hairline at any zoom
      ctx.font = `${11 / view.zoom}px system-ui, sans-serif`;
      ctx.textBaseline = 'top';
      for (const bin of layout.bins) {
        const placements = output.pack.bins[bin.binIndex]?.placements ?? [];
        for (const placement of placements) {
          const sourceIndex = placement.sourceIndex;
          const name = sourceIndex === undefined ? '' : (output.sprites[sourceIndex]?.name ?? '');
          const hovered = state.ui.hoverId !== null && name === state.ui.hoverId;
          const px = bin.x + placement.x;
          const py = bin.y + placement.y;

          ctx.strokeStyle = hovered ? '#ffd54f' : 'rgba(120, 180, 255, 0.85)';
          ctx.strokeRect(px, py, placement.width, placement.height);

          if (hovered) {
            ctx.fillStyle = 'rgba(255, 213, 79, 0.12)';
            ctx.fillRect(px, py, placement.width, placement.height);
          }

          if (name) {
            const metrics = ctx.measureText(name);
            ctx.fillStyle = 'rgba(10, 12, 16, 0.75)';
            ctx.fillRect(px, py, Math.min(metrics.width + 4 / view.zoom, placement.width), 12 / view.zoom);
            ctx.fillStyle = hovered ? '#ffd54f' : '#cfe3ff';
            ctx.fillText(name, px + 2 / view.zoom, py + 1 / view.zoom);
          }
        }
      }
    }
    ctx.restore();
  }, [layout, view, output, state.ui.overlays, state.ui.hoverId, containerSize]);

  useEffect(() => {
    draw();
  }, [draw]);

  const packing = state.pack.status === 'packing';
  // WP7: determinate bar once the worker/fallback reports phase progress;
  // stays indeterminate for the first tick (and for hosts that send none).
  const progress = packing ? state.pack.progress : undefined;

  return (
    <section className="pane pane-preview" aria-label="Atlas preview">
      <div className="pane-header">
        <h2>Preview</h2>
        <div className="preview-tools">
          <label className="checkbox-inline">
            <input
              type="checkbox"
              checked={state.ui.overlays}
              onChange={actions.toggleOverlays}
            />
            <span>Frames</span>
          </label>
          <button type="button" className="btn btn-small" onClick={fitView} disabled={!layout}>
            Fit
          </button>
          <span className="zoom-readout" aria-hidden="true">
            {layout ? `${Math.round(view.zoom * 100)}%` : ''}
          </span>
        </div>
      </div>

      <div className="preview-body" ref={containerRef}>
        {packing && (
          <div
            className="pack-progress"
            data-testid="pack-progress"
            data-determinate={progress ? 'true' : 'false'}
            data-percent={progress ? Math.round(progress.percent) : undefined}
            role="progressbar"
            aria-label="Packing atlases"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={progress ? Math.round(progress.percent) : undefined}
            aria-valuetext={
              progress
                ? `Packing ${progress.phase}: ${progress.completed} of ${progress.total} (${Math.round(progress.percent)}%)`
                : undefined
            }
          >
            <div
              className={`pack-progress-bar${progress ? ' is-determinate' : ''}`}
              style={progress ? { width: `${progress.percent}%` } : undefined}
            />
          </div>
        )}
        {state.pack.status === 'error' && (
          <div className="preview-error" role="alert">
            Packing failed: {state.pack.error}
          </div>
        )}
        <canvas
          ref={canvasRef}
          className="preview-canvas"
          aria-label={
            layout
              ? `Atlas preview: ${describeAtlas(output, stats)}`
              : 'No atlas packed yet'
          }
          style={{ cursor: isPanning ? 'grabbing' : layout ? 'grab' : 'default' }}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerLeave={onPointerLeaveCanvas}
        />
        {!layout && state.pack.status !== 'packing' && state.pack.status !== 'error' && (
          <div className="preview-empty">
            <p>Pack output appears here.</p>
            <p>Import sprites to see the atlas.</p>
          </div>
        )}
      </div>

      {stats && (
        <div className="preview-stats">
          {stats.bins.map((bin) => (
            <span key={bin.imageName} className="stat">
              <strong>{bin.imageName}</strong> {bin.width}×{bin.height} · {bin.occupancyPct}% ·{' '}
              {formatBytes(bin.width * bin.height * 4)}
            </span>
          ))}
          <span className="stat stat-total">
            {stats.spriteCount} sprite{stats.spriteCount === 1 ? '' : 's'}
            {stats.unplacedCount > 0 ? ` · ${stats.unplacedCount} unplaced` : ''} ·{' '}
            {stats.occupancyPct}% occupancy · {formatBytes(stats.rawMemoryBytes)} raw
          </span>
        </div>
      )}

      {/* Screen-reader atlas summary (SPEC §3 a11y). */}
      <p className="visually-hidden" aria-live="polite">
        {layout && output
          ? `Atlas summary: ${describeAtlas(output, stats)}.`
          : 'No atlas packed yet.'}
      </p>
    </section>
  );
}

function describeAtlas(output: PackAtlasOutput | undefined, stats: ReturnType<typeof computeAtlasStats> | null): string {
  if (!output || !stats) return 'empty';
  const binList = stats.bins
    .map((bin) => `${bin.imageName} ${bin.width} by ${bin.height} pixels, ${bin.occupancyPct} percent full`)
    .join('; ');
  return `${stats.binCount} atlas bin${stats.binCount === 1 ? '' : 's'} (${binList}); ${stats.spriteCount} sprites placed; ${formatBytes(stats.rawMemoryBytes)} of raw texture memory.`;
}