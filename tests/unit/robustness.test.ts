/**
 * WP7 robustness unit tests (SPEC §7.6 large-set path + §4 budget warnings).
 *
 * Covers the incremental-progress plumbing (protocol message → worker
 * client → tracker → reducer → progress bar), the forced-strategy override
 * used by the e2e fallback test, the pixel-budget notice surfaced by the
 * memory banner, and the pipeline's per-phase progress hook.
 *
 * Canvas work runs against the software-canvas double (`fake-canvas.ts`);
 * large-set timing/pipeline behaviour lives in `large-set.test.ts`.
 */

import { describe, expect, it } from 'vitest';
import {
  PACK_PHASE_WEIGHTS,
  PackProgressTracker,
  WorkerPackClient,
  forcedPackStrategy,
  packAtlases,
} from '../../src/core/pack-client';
import type { PackProgressUpdate } from '../../src/core/pack-client';
import { runPackPipeline } from '../../src/core/render/pipeline';
import type { PipelineSpriteInput } from '../../src/core/render/pipeline';
import type { PackProgressPhase, PackWorkerMessage } from '../../src/workers/pack-protocol';
import type { PackAtlasRequest } from '../../src/workers/pack-protocol';
import { FakeCanvas, createFakeRenderDeps } from './fake-canvas';
import { INITIAL_STATE, reducer } from '../../src/app/state/reducer';
import type { AppAction } from '../../src/app/state/types';
import { computePixelBudgetNotice } from '../../src/app/state/memory';
import type { SpriteEntry } from '../../src/app/state/types';
import { DEFAULT_SETTINGS } from '../../src/app/state/defaults';
import type { DecodedImage } from '../../src/core/decode-client';

/* ------------------------------------------------------------------ */
/* Forced strategy override (e2e fallback hook)                        */
/* ------------------------------------------------------------------ */

describe('forcedPackStrategy (SPEC §7.6 e2e override)', () => {
  it('maps ?packStrategy=main / main-thread to the fallback', () => {
    expect(forcedPackStrategy('?packStrategy=main')).toBe('main-thread');
    expect(forcedPackStrategy('?packStrategy=main-thread')).toBe('main-thread');
  });

  it('maps ?packStrategy=worker to the worker path', () => {
    expect(forcedPackStrategy('?packStrategy=worker')).toBe('worker');
  });

  it('ignores unknown values and absent params (normal detection wins)', () => {
    expect(forcedPackStrategy('?packStrategy=magic')).toBeUndefined();
    expect(forcedPackStrategy('')).toBeUndefined();
    expect(forcedPackStrategy('?other=1')).toBeUndefined();
  });

  it('finds the param among other query params', () => {
    expect(forcedPackStrategy('?a=1&packStrategy=main&b=2')).toBe('main-thread');
  });
});

/* ------------------------------------------------------------------ */
/* Progress tracker: weighted, monotonic percent                       */
/* ------------------------------------------------------------------ */

describe('PackProgressTracker', () => {
  it('weights phases and produces a monotonic 0–100 percent', () => {
    const tracker = new PackProgressTracker();
    const percents: number[] = [];

    // Trim 3 sprites: 0/3, 1/3, 2/3, 3/3 → 0%, 10%, 20%, 30%.
    percents.push(tracker.update('trim', 0, 3).percent);
    percents.push(tracker.update('trim', 1, 3).percent);
    percents.push(tracker.update('trim', 2, 3).percent);
    percents.push(tracker.update('trim', 3, 3).percent);
    expect(percents).toEqual([0, 10, 20, 30]);

    // Pack single call: +10% → 40%.
    tracker.update('pack', 0, 1);
    expect(tracker.update('pack', 1, 1).percent).toBe(40);

    // Render half done: +20% → 60%.
    expect(tracker.update('render', 5, 10).percent).toBe(60);

    // Encode all bins: +20% → 100%... but render is only half: stays 60+?
    // Encode complete adds 20% → render(50%) contributes 20% + encode 20% = 40+20+20 = 80.
    tracker.update('encode', 0, 2);
    expect(tracker.update('encode', 2, 2).percent).toBe(80);

    // Monotonic: an out-of-order/late tick never goes backwards.
    const last = tracker.update('trim', 0, 3).percent;
    expect(last).toBeGreaterThanOrEqual(80);
  });

  it('treats a phase with no work as complete once reported', () => {
    const tracker = new PackProgressTracker();
    // Empty trim (total 0) counts as done: 30%.
    expect(tracker.update('trim', 0, 0).percent).toBe(30);
  });

  it('clamps overshooting counts and resets between runs', () => {
    const tracker = new PackProgressTracker();
    expect(tracker.update('trim', 99, 10).percent).toBe(30); // clamped to 1
    tracker.reset();
    expect(tracker.update('trim', 0, 1).percent).toBe(0);
  });

  it('phase weights sum to 1', () => {
    const sum = Object.values(PACK_PHASE_WEIGHTS).reduce((a, b) => a + b, 0);
    expect(sum).toBeCloseTo(1, 10);
  });
});

/* ------------------------------------------------------------------ */
/* Worker client: id-correlated progress forwarding                    */
/* ------------------------------------------------------------------ */

class ProgressFakeWorker {
  onmessage: ((event: MessageEvent<PackWorkerMessage>) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  sent: PackAtlasRequest[] = [];

  postMessage(msg: PackAtlasRequest): void {
    this.sent.push(msg);
  }

  terminate(): void {}
}

describe('WorkerPackClient progress forwarding (WP7 protocol)', () => {
  it('forwards pack-progress messages to the matching request only', async () => {
    const worker = new ProgressFakeWorker();
    const client = new WorkerPackClient(() => worker as unknown as Worker);

    const updates: { id: number; phase: PackProgressPhase; completed: number; total: number }[] = [];
    const pendingA = client.pack(
      { sprites: [], pack: { mode: 'grid', maxWidth: 8, maxHeight: 8 } },
      (p) => updates.push({ id: 0, phase: p.phase, completed: p.completed, total: p.total }),
    );

    const req = worker.sent[0];
    // Progress for this id, then a late/foreign id, then more for ours.
    worker.onmessage?.(
      new MessageEvent('message', {
        data: { kind: 'pack-progress', id: req.id, phase: 'trim', completed: 1, total: 4 },
      }),
    );
    worker.onmessage?.(
      new MessageEvent('message', {
        data: { kind: 'pack-progress', id: req.id + 99, phase: 'trim', completed: 9, total: 9 },
      }),
    );
    worker.onmessage?.(
      new MessageEvent('message', {
        data: { kind: 'pack-progress', id: req.id, phase: 'encode', completed: 1, total: 1 },
      }),
    );

    expect(updates).toEqual([
      { id: 0, phase: 'trim', completed: 1, total: 4 },
      { id: 0, phase: 'encode', completed: 1, total: 1 },
    ]);

    // Resolve normally afterwards.
    worker.onmessage?.(
      new MessageEvent('message', {
        data: {
          kind: 'pack-result',
          id: req.id,
          ok: true,
          pack: {
            mode: 'grid',
            bins: [],
            unplaced: [],
            warnings: [],
            padding: 2,
            extrude: 0,
            scale: 1,
            nearestNeighbour: true,
            allowRotation: false,
          },
          sprites: [],
          atlases: [],
        },
      }),
    );
    await pendingA;
    client.close();
  });

  it('packAtlases (main-thread) drives onProgress through the pipeline hook', async () => {
    const sources: DecodedImage[] = [
      { name: 'a', fileName: 'a.png', width: 4, height: 4, pixels: solidCanvas(4, 4) },
      { name: 'b', fileName: 'b.png', width: 4, height: 4, pixels: solidCanvas(4, 4) },
    ];
    const seen: PackProgressPhase[] = [];
    const output = await packAtlases(sources, {
      pack: { mode: 'grid', maxWidth: 16, maxHeight: 16, padding: 0 },
      strategy: 'main-thread',
      mainThreadDeps: createFakeRenderDeps(),
      yieldStep: async () => {},
      jsonFormats: ['hash'],
      onProgress: (update: PackProgressUpdate) => {
        seen.push(update.phase);
        expect(update.percent).toBeGreaterThanOrEqual(0);
        expect(update.percent).toBeLessThanOrEqual(100);
      },
    });
    expect(output.strategy).toBe('main-thread');
    // Phases in order: trim ticks, pack, render ticks, encode ticks.
    expect(seen[0]).toBe('trim');
    expect(seen[seen.length - 1]).toBe('encode');
    expect(new Set(seen)).toEqual(new Set(['trim', 'pack', 'render', 'encode']));
  });
});

/** Tiny solid-source canvas for the main-thread fallback tests. */
function solidCanvas(w: number, h: number): CanvasImageSource {
  const canvas = new FakeCanvas(w, h);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('no fake ctx');
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = 255; // R
    data[i + 3] = 255; // A
  }
  ctx.putImageData({ data, width: w, height: h }, 0, 0);
  return canvas as unknown as CanvasImageSource;
}

/* ------------------------------------------------------------------ */
/* Pipeline progress hook                                              */
/* ------------------------------------------------------------------ */

describe('runPackPipeline onProgress hook (WP7)', () => {
  function inputs(n: number): PipelineSpriteInput[] {
    return Array.from({ length: n }, (_, i) => ({
      name: `s${i}`,
      fileName: `s${i}.png`,
      pixels: {
        width: 4,
        height: 4,
        data: new Uint8ClampedArray(4 * 4 * 4).fill(255),
      },
    }));
  }

  it('emits per-sprite trim, pack, per-placement render and per-bin encode ticks', async () => {
    const ticks: { phase: PackProgressPhase; completed: number; total: number }[] = [];
    const result = await runPackPipeline(
      inputs(6),
      {
        pack: { mode: 'grid', maxWidth: 16, maxHeight: 16, padding: 0 },
        trim: false,
        jsonFormats: ['hash'],
        imageFormat: 'png',
        onProgress: (phase, completed, total) => ticks.push({ phase, completed, total }),
      },
      createFakeRenderDeps(),
    );

    const trim = ticks.filter((t) => t.phase === 'trim');
    expect(trim).toHaveLength(7); // 0/6 start + one per sprite
    expect(trim[trim.length - 1]).toEqual({ phase: 'trim', completed: 6, total: 6 });

    const pack = ticks.filter((t) => t.phase === 'pack');
    expect(pack).toEqual([
      { phase: 'pack', completed: 0, total: 1 },
      { phase: 'pack', completed: 1, total: 1 },
    ]);

    const render = ticks.filter((t) => t.phase === 'render');
    const placements = result.pack.bins.reduce((sum, b) => sum + b.placements.length, 0);
    expect(render[render.length - 1]).toEqual({ phase: 'render', completed: placements, total: placements });

    const encode = ticks.filter((t) => t.phase === 'encode');
    expect(encode[encode.length - 1]).toEqual({
      phase: 'encode',
      completed: result.atlases.length,
      total: result.atlases.length,
    });

    // Every tick's counts are within bounds.
    for (const t of ticks) {
      expect(t.completed).toBeGreaterThanOrEqual(0);
      expect(t.total).toBeGreaterThanOrEqual(0);
      expect(t.completed).toBeLessThanOrEqual(Math.max(t.total, t.completed === 0 ? 1 : t.total));
    }
  });

  it('no onProgress → identical output (progress is purely informational)', async () => {
    const a = await runPackPipeline(
      inputs(3),
      {
        pack: { mode: 'grid', maxWidth: 16, maxHeight: 16, padding: 0 },
        trim: false,
        jsonFormats: ['hash', 'array'],
        imageFormat: 'png',
      },
      createFakeRenderDeps(),
    );
    const b = await runPackPipeline(
      inputs(3),
      {
        pack: { mode: 'grid', maxWidth: 16, maxHeight: 16, padding: 0 },
        trim: false,
        jsonFormats: ['hash', 'array'],
        imageFormat: 'png',
        onProgress: () => {},
      },
      createFakeRenderDeps(),
    );
    expect(a.pack.bins.length).toBe(b.pack.bins.length);
    expect(a.atlases[0].hashJson).toBe(b.atlases[0].hashJson);
    expect(a.atlases[0].arrayJson).toBe(b.atlases[0].arrayJson);
  });
});

/* ------------------------------------------------------------------ */
/* Reducer: pack progress lifecycle                                    */
/* ------------------------------------------------------------------ */

describe('reducer pack/progress (WP7)', () => {
  const update: PackProgressUpdate = { phase: 'trim', completed: 1, total: 2, percent: 15 };

  it('pack/started clears stale progress from a superseded run', () => {
    const packing = reducer(
      { ...INITIAL_STATE, pack: { status: 'done', progress: update, output: undefined } },
      { type: 'pack/started' },
    );
    expect(packing.pack.status).toBe('packing');
    expect(packing.pack.progress).toBeUndefined();
  });

  it('pack/progress updates only while packing', () => {
    const packing = reducer(INITIAL_STATE, { type: 'pack/started' });
    const withProgress = reducer(packing, { type: 'pack/progress', progress: update });
    expect(withProgress.pack.progress).toEqual(update);

    // After success, stale ticks are ignored.
    const done = reducer(withProgress, {
      type: 'pack/succeeded',
      output: {
        pack: {
          mode: 'grid',
          bins: [],
          unplaced: [],
          warnings: [],
          padding: 2,
          extrude: 0,
          scale: 1,
          nearestNeighbour: true,
          allowRotation: false,
        },
        sprites: [],
        atlases: [],
        strategy: 'worker',
      },
    });
    expect(done.pack.status).toBe('done');
    const ignored = reducer(done, { type: 'pack/progress', progress: update });
    expect(ignored.pack.progress).toBeUndefined();
  });

  it('pack/progress never rewinds the visible percent (mid-run fallback)', () => {
    // Worker reported 60%, then the run falls back to the main-thread path
    // whose fresh tracker starts at 5% — the bar must hold at 60%.
    const packing = reducer(INITIAL_STATE, { type: 'pack/started' });
    const high = reducer(packing, {
      type: 'pack/progress',
      progress: { phase: 'render', completed: 6, total: 10, percent: 60 },
    });
    const low = reducer(high, {
      type: 'pack/progress',
      progress: { phase: 'trim', completed: 1, total: 20, percent: 5 },
    });
    expect(low.pack.progress!.percent).toBe(60);
    // The phase/completed/total detail still reflects the latest tick.
    expect(low.pack.progress!.phase).toBe('trim');
    expect(low.pack.progress!.completed).toBe(1);
  });

  it('pack/reset drops progress', () => {
    const packing = reducer(INITIAL_STATE, { type: 'pack/started' });
    const withProgress = reducer(packing, { type: 'pack/progress', progress: update });
    const idle = reducer(withProgress, { type: 'pack/reset' } satisfies AppAction);
    expect(idle.pack.status).toBe('idle');
    expect(idle.pack.progress).toBeUndefined();
  });
});

/* ------------------------------------------------------------------ */
/* Pixel-budget notice (SPEC §4 surfacing in the UI)                   */
/* ------------------------------------------------------------------ */

const BUDGET_DEFAULTS = {
  maxWidth: DEFAULT_SETTINGS.maxWidth,
  maxHeight: DEFAULT_SETTINGS.maxHeight,
  multiBin: DEFAULT_SETTINGS.multiBin,
  scale: DEFAULT_SETTINGS.scale,
};

function entryWithPixels(pixels: number): SpriteEntry {
  const side = Math.round(Math.sqrt(pixels));
  return {
    id: `e${pixels}`,
    name: `e${pixels}`,
    fileName: `e${pixels}.png`,
    relativePath: `e${pixels}.png`,
    sourceBytes: pixels * 4,
    status: 'ok',
    included: true,
    width: side,
    height: side,
  };
}

describe('computePixelBudgetNotice (WP7 banner fallback)', () => {
  it('returns null for an empty set', () => {
    expect(computePixelBudgetNotice([], BUDGET_DEFAULTS)).toBeNull();
  });

  it('stays quiet below the utilisation threshold', () => {
    // 2048² × 0.5 = ~2M px, under the 0.9 threshold.
    const entries = [entryWithPixels(1024 * 1024), entryWithPixels(1024 * 1024)];
    expect(computePixelBudgetNotice(entries, BUDGET_DEFAULTS)).toBeNull();
  });

  it('fires above the threshold with actionable advice (multi-bin on)', () => {
    // 2048² × 0.95 ≈ 3.93M px → exceeds the 0.9 threshold.
    const entries = [entryWithPixels(Math.round(2048 * 2048 * 0.5)), entryWithPixels(Math.round(2048 * 2048 * 0.45))];
    const notice = computePixelBudgetNotice(entries, BUDGET_DEFAULTS);
    expect(notice).not.toBeNull();
    expect(notice!.utilization).toBeGreaterThan(0.9);
    expect(notice!.message).toMatch(/Multi-bin packing/i);
  });

  it('suggests multi-bin when it is off', () => {
    const entries = [entryWithPixels(Math.round(2048 * 2048 * 0.95))];
    const notice = computePixelBudgetNotice(entries, { ...BUDGET_DEFAULTS, multiBin: false });
    expect(notice).not.toBeNull();
    expect(notice!.message).toMatch(/Enable multi-bin packing/i);
  });
});
