/**
 * Typed postMessage protocol for the pack worker (SPEC §8.3): decoded
 * sprite bitmaps go IN as transferables, encoded atlas images come back
 * as transferred ArrayBuffers alongside pure-data JSON metadata.
 *
 * Kept in a sibling module so the WP2 decode protocol stays untouched.
 */

import type { AtlasJsonFormat } from '../core/export/json';
import type { PackOptions, PackResult } from '../core/pack';
import type { RenderImageFormat } from '../core/render/types';
import type { TrimInfo } from '../core/trim';

/** Numeric correlation id for request/response pairing. */
export type PackRequestId = number;

/** Main thread → worker: one decoded sprite with its pixels attached. */
export interface PackWorkerSprite {
  /** Sanitized frame name (ingest naming), echoed on results. */
  name: string;
  /** Original base file name (JSON Array `filename` metadata). */
  fileName?: string;
  /** Position in the input array; echoed back as `sourceIndex`. */
  sourceIndex: number;
  /** Decoded image; transferred with the request (zero-copy). */
  pixels: ImageBitmap;
}

/** Main thread → worker: run the full pack pipeline for one atlas set. */
export interface PackAtlasRequest {
  kind: 'pack-atlas';
  id: PackRequestId;
  sprites: PackWorkerSprite[];
  /** Packing options (mode, bin size, padding, extrude, scale, …). */
  pack: PackOptions;
  /** Keep trimmed pixels centred at original dimensions (SPEC §5.3). */
  keepOriginalSize?: boolean;
  /** Trim transparent borders (SPEC §5.3); default true. */
  trim?: boolean;
  /** JSON schemas to emit per atlas; default `['hash']` (SPEC §6.2). */
  jsonFormats?: AtlasJsonFormat[];
  /** Atlas image format; default `png` (SPEC §6.1). */
  imageFormat?: RenderImageFormat;
  /** WebP encode quality 0–1 (ignored for PNG). */
  webpQuality?: number;
}

/** Worker → main thread: per-sprite trim results (same order as request). */
export interface PackWorkerSpriteResult {
  name: string;
  trim: TrimInfo;
  keepOriginalSize: boolean;
}

/** Worker → main thread: one encoded + described atlas bin. */
export interface PackWorkerAtlas {
  /** 1-based atlas number: files are `atlas-<n>.*` (SPEC §6.2/§6.4). */
  number: number;
  width: number;
  height: number;
  /** Atlas image file name, e.g. `atlas-1.png`. */
  imageName: string;
  /** Encoded atlas bytes; transferred (zero-copy). */
  image: ArrayBuffer;
  /** MIME type of `image` (`image/png` or `image/webp`). */
  imageMime: string;
  /** JSON Hash file name, e.g. `atlas-1.json` (when `hash` selected). */
  hashJsonName?: string;
  hashJson?: string;
  /** JSON Array file name, e.g. `atlas-1-array.json` (when `array` selected). */
  arrayJsonName?: string;
  arrayJson?: string;
}

/** Worker → main thread: successful pipeline run. */
export interface PackAtlasSuccess {
  kind: 'pack-result';
  id: PackRequestId;
  ok: true;
  /** Pure-data packing result (bins, placements, warnings, unplaced). */
  pack: PackResult;
  sprites: PackWorkerSpriteResult[];
  atlases: PackWorkerAtlas[];
}

/** Pipeline failure codes surfaced to the client. */
export type PackPipelineErrorCode =
  | 'invalid-input'
  | 'offscreen-unsupported'
  | 'render-failed';

/** Worker → main thread: isolated pipeline failure (never throws across). */
export interface PackAtlasFailure {
  kind: 'pack-result';
  id: PackRequestId;
  ok: false;
  error: {
    code: PackPipelineErrorCode;
    message: string;
  };
}

export type PackAtlasResponse = PackAtlasSuccess | PackAtlasFailure;

/**
 * Worker → main thread: incremental progress of one in-flight run (WP7).
 * Emitted per work unit (per sprite in trim/render, per bin in encode) and
 * correlated by `id` like the responses. Purely additive: older clients
 * that ignore unknown `kind`s keep working unchanged.
 */
export type PackProgressPhase = 'trim' | 'pack' | 'render' | 'encode';

export interface PackWorkerProgress {
  kind: 'pack-progress';
  id: PackRequestId;
  /** Pipeline phase the unit belongs to. */
  phase: PackProgressPhase;
  /** Work units completed so far in this phase. */
  completed: number;
  /** Total work units in this phase. */
  total: number;
}

/** Worker → main thread: liveness/capability probe result. */
export interface PackWorkerReady {
  kind: 'pack-ready';
  offscreenCanvas: boolean;
}

/** Main thread → worker: capability probe. */
export interface PackPingRequest {
  kind: 'ping';
}

export type PackWorkerMessage =
  | PackAtlasRequest
  | PackPingRequest
  | PackAtlasResponse
  | PackWorkerReady
  | PackWorkerProgress;