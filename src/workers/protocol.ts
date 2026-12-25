/**
 * Typed postMessage protocol shared by the main thread (decode-client) and
 * the decode worker (SPEC §8.3: workers use transferables — ArrayBuffer in,
 * ImageBitmap out).
 */

import type { IngestErrorCode } from '../core/ingest/types';

/** Numeric correlation id for request/response pairing. */
export type RequestId = number;

/** Main thread → worker: decode one sprite source. */
export interface DecodeRequest {
  kind: 'decode';
  id: RequestId;
  /** Assigned frame name (with folder prefix), echoed on the response. */
  name: string;
  fileName: string;
  /** Raw file bytes; transferred (zero-copy) to the worker. */
  buffer: ArrayBuffer;
  mimeType: string;
  /** Per-file pixel cap per side (SPEC §4, default 8192). */
  maxSide: number;
}

/** Worker → main thread: successful decode. `bitmap` is transferred. */
export interface DecodeSuccess {
  kind: 'decode-result';
  id: RequestId;
  ok: true;
  name: string;
  fileName: string;
  width: number;
  height: number;
  bitmap: ImageBitmap;
}

/** Worker → main thread: isolated per-file failure. */
export interface DecodeFailure {
  kind: 'decode-result';
  id: RequestId;
  ok: false;
  error: {
    code: IngestErrorCode;
    message: string;
  };
}

export type DecodeResponse = DecodeSuccess | DecodeFailure;

/** Worker → main thread: worker-side liveness probe result. */
export interface WorkerReady {
  kind: 'ready';
  createImageBitmap: boolean;
}

export type WorkerMessage = DecodeRequest | DecodeResponse | WorkerReady;

/** Type guard: is this a decode result (success or failure)? */
export function isDecodeResponse(msg: WorkerMessage): msg is DecodeResponse {
  return msg.kind === 'decode-result';
}