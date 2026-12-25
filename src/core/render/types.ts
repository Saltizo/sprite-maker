/**
 * Shared render types and the injectable canvas seam (SPEC §6, §7.6, §8.3).
 *
 * The composite path talks to the platform only through `RenderDeps`, so:
 * - the pack worker injects OffscreenCanvas-backed deps,
 * - the chunked main-thread fallback injects HTMLCanvasElement deps,
 * - unit tests inject recording fakes (no real canvas needed in jsdom).
 */

import type { PackBin } from '../pack';

/** Atlas image output formats (SPEC §6.1: PNG default, WebP optional). */
export type RenderImageFormat = 'png' | 'webp';

/** Minimal ImageData shape (structurally compatible with the DOM `ImageData`). */
export interface RenderImageData {
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

/** Minimum structural surface of a 2D context used by the compositor. */
export interface RenderContext2D {
  imageSmoothingEnabled: boolean;
  drawImage(
    image: CanvasImageSource,
    dx: number,
    dy: number,
  ): void;
  drawImage(
    image: CanvasImageSource,
    dx: number,
    dy: number,
    dw: number,
    dh: number,
  ): void;
  drawImage(
    image: CanvasImageSource,
    sx: number,
    sy: number,
    sw: number,
    sh: number,
    dx: number,
    dy: number,
    dw: number,
    dh: number,
  ): void;
  save(): void;
  restore(): void;
  translate(x: number, y: number): void;
  rotate(angle: number): void;
  clearRect(x: number, y: number, w: number, h: number): void;
  createImageData(width: number, height: number): RenderImageData;
  putImageData(imageData: RenderImageData, dx: number, dy: number): void;
  getImageData(x: number, y: number, w: number, h: number): RenderImageData;
}

/** Minimal structural surface of a canvas used by the compositor. */
export interface RenderCanvas {
  width: number;
  height: number;
  getContext(contextId: '2d'): RenderContext2D | null;
}

/** Platform services the compositor needs; injected for testability. */
export interface RenderDeps {
  /** Create an empty canvas of the given pixel size (OffscreenCanvas or HTMLCanvasElement). */
  createCanvas(width: number, height: number): RenderCanvas;
  /**
   * Encode a composited canvas to a Blob. PNG is mandatory (SPEC §6.1);
   * WebP is the optional secondary format.
   */
  encode(canvas: RenderCanvas, format: RenderImageFormat, quality?: number): Promise<Blob>;
}

/** One composited atlas bin ready for encoding/export (SPEC §6). */
export interface RenderedAtlas {
  /** The pack bin this atlas was rendered from (geometry + placements). */
  bin: PackBin;
  /** Composited canvas with the bin's used (content-tight) extents. */
  canvas: RenderCanvas;
}

/** Options for `renderAtlas`. */
export interface RenderAtlasOptions {
  /** Nearest-neighbour sampling for pixel art (SPEC §5.6); default false. */
  nearestNeighbour?: boolean;
  /**
   * WP7 progress hook: called after every placement's pixels are drawn,
   * with the running placement count across ALL bins and the total. Used
   * to drive the determinate progress bar; does not affect output.
   */
  onPlacementProgress?: (completed: number, total: number) => void;
}