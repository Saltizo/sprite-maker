/**
 * Real-platform `RenderDeps` implementations (SPEC §6.1/§7.6):
 * - `offscreenRenderDeps()` — OffscreenCanvas-backed, for the pack worker;
 * - `domRenderDeps()` — HTMLCanvasElement-backed, for the chunked
 *   main-thread fallback and any non-worker host.
 *
 * Encoding uses the browser-native encoder: `OffscreenCanvas.convertToBlob`
 * with the `canvas.toBlob` fallback (SPEC §6.1). Both paths accept PNG
 * (mandatory) and WebP (optional secondary).
 */

import type { RenderCanvas, RenderDeps, RenderImageFormat } from './types';

/**
 * Feature-detect OffscreenCanvas (SPEC §7.6: Safari ≥ 16.4 per caniuse).
 * Injectable global for tests, like the decode environment detection.
 */
export function detectOffscreenCanvas(globalObj: unknown = globalThis): boolean {
  const g = globalObj as Record<string, unknown> | null;
  return typeof g?.OffscreenCanvas === 'function';
}

/** MIME type for an atlas image format. */
function mimeType(format: RenderImageFormat): string {
  return format === 'webp' ? 'image/webp' : 'image/png';
}

/** Wrap `HTMLCanvasElement.toBlob` (callback API) in a promise. */
function canvasToBlob(canvas: HTMLCanvasElement, type: string, quality?: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) resolve(blob);
        else reject(new Error(`toBlob failed for ${type}`));
      },
      type,
      quality,
    );
  });
}

/** Encode a canvas via the platform-native encoder (SPEC §6.1). */
async function encodeCanvas(
  canvas: RenderCanvas,
  format: RenderImageFormat,
  quality?: number,
): Promise<Blob> {
  const type = mimeType(format);

  // Worker / modern path: OffscreenCanvas.convertToBlob.
  const offscreen = canvas as unknown as {
    convertToBlob?: (options: { type: string; quality?: number }) => Promise<Blob>;
  };
  if (typeof offscreen.convertToBlob === 'function') {
    const options: { type: string; quality?: number } = { type };
    if (format === 'webp' && quality !== undefined) options.quality = quality;
    return offscreen.convertToBlob(options);
  }

  // Main-thread fallback: HTMLCanvasElement.toBlob.
  const html = canvas as unknown as HTMLCanvasElement;
  if (typeof html.toBlob === 'function') {
    return canvasToBlob(html, type, format === 'webp' ? quality : undefined);
  }

  throw new Error(`render deps: no encoder available for ${type}`);
}

/**
 * OffscreenCanvas-backed deps for the pack worker (SPEC §7.6/§8.3). Only
 * call this where `OffscreenCanvas` exists (the worker feature-detects
 * before constructing these).
 */
export function offscreenRenderDeps(): RenderDeps {
  return {
    createCanvas(width, height) {
      // globalThis.OffscreenCanvas is feature-detected by the caller
      // (worker shell) — the cast keeps lib.webworker out of this module.
      const Ctor = (globalThis as unknown as {
        OffscreenCanvas: new (width: number, height: number) => RenderCanvas;
      }).OffscreenCanvas;
      return new Ctor(width, height);
    },
    encode: encodeCanvas,
  };
}

/** HTMLCanvasElement-backed deps for the main thread (fallback + previews). */
export function domRenderDeps(): RenderDeps {
  return {
    createCanvas(width, height) {
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      // HTMLCanvasElement satisfies the structural seam.
      return canvas as unknown as RenderCanvas;
    },
    encode: encodeCanvas,
  };
}