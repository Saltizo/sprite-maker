/**
 * Chunked main-thread pack fallback (SPEC §7.6): runs the same pipeline
 * as the pack worker but yields to `requestAnimationFrame` between
 * sprites and bins so the UI stays responsive when workers or
 * OffscreenCanvas are unavailable (old Safari).
 */

import type { RenderDeps } from './types';
import { domRenderDeps } from './deps';
import {
  runPackPipeline,
  type PipelineOptions,
  type PipelineResult,
  type PipelineSpriteInput,
} from './pipeline';

/**
 * Build a yield step: rAF when available, `setTimeout(0)` otherwise
 * (jsdom / exotic hosts). Injectable global for tests.
 */
export function frameYield(globalObj: unknown = globalThis): () => Promise<void> {
  const g = globalObj as { requestAnimationFrame?: (callback: () => void) => number } | null;
  return () =>
    new Promise<void>((resolve) => {
      if (typeof g?.requestAnimationFrame === 'function') {
        g.requestAnimationFrame(() => resolve());
      } else {
        setTimeout(resolve, 0);
      }
    });
}

/** Options for `packOnMainThread` (pipeline options + injectable seams). */
export interface MainThreadPackOptions extends Omit<PipelineOptions, 'yieldStep'> {
  /** Injectable DOM deps (tests); defaults to HTMLCanvasElement deps. */
  deps?: RenderDeps;
  /** Injectable yield step (tests); defaults to `frameYield()`. */
  yieldStep?: () => Promise<void>;
}

/**
 * Pack + render + encode + describe on the main thread, chunked with
 * yields. Same deterministic output as the worker path (SPEC §5.6).
 */
export async function packOnMainThread(
  inputs: readonly PipelineSpriteInput[],
  options: MainThreadPackOptions,
): Promise<PipelineResult> {
  const yieldStep = options.yieldStep ?? frameYield();
  const { deps, ...pipelineOptions } = options;
  return runPackPipeline(inputs, { ...pipelineOptions, yieldStep }, deps ?? domRenderDeps());
}