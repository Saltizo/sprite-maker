/**
 * Shared types and constants for sprite ingest (SPEC §4).
 *
 * Framework-free: no DOM APIs are required by this module, so the same
 * naming/validation pipeline can run in a worker, on the main thread, or in
 * a future CLI host (SPEC §8.3).
 */

/** Default per-file cap in pixels per side (SPEC §4, configurable). */
export const DEFAULT_MAX_SIDE = 8192;

/** Image formats accepted in v1 (SPEC §4 + review D4: AVIF is advertised
 * by the picker/copy and decoded by Chromium, so it is allowlisted too). */
export const DEFAULT_ALLOWED_EXTENSIONS: readonly string[] = [
  'png',
  'jpg',
  'jpeg',
  'webp',
  'bmp',
  'gif',
  'svg',
  'avif',
];

/** A raw source file as produced by ingest, before decoding. */
export interface SpriteSource {
  /** Unique, sanitized frame name with folder prefix, e.g. `enemies/slime_0`. */
  name: string;
  /** Original base file name, e.g. `slime.png`. */
  fileName: string;
  /** Path relative to the import root (drop root, ZIP root, directory root). */
  relativePath: string;
  /** Best-guess MIME type (`image/png`, …). */
  mimeType: string;
  /** Raw byte count. */
  size: number;
  /** Raw file bytes (owned by this object; safe to transfer to a worker). */
  data: Uint8Array;
}

/** Per-file failure codes. Every failure is isolated; a batch never aborts. */
export type IngestErrorCode =
  | 'zero-size'
  | 'non-image'
  | 'decode-failed'
  | 'size-cap-exceeded'
  | 'read-failed'
  | 'zip-error'
  | 'zip-depth-exceeded';

/** A single per-file error (SPEC §4: errors never abort the batch). */
export interface IngestError {
  code: IngestErrorCode;
  message: string;
  /** Base file name the error refers to (for UI badges). */
  fileName: string;
  /** Assigned frame name when the file passed naming but failed later. */
  name?: string;
}

/** One accepted file after validation + naming. */
export interface IngestSuccess {
  ok: true;
  source: SpriteSource;
}

/** Result of ingesting one file. */
export type IngestOutcome = IngestSuccess | { ok: false; error: IngestError };

/** Normalized batch result: successful sources plus isolated per-file errors. */
export interface IngestBatch {
  sources: SpriteSource[];
  errors: IngestError[];
}

/**
 * A file as handed to ingest. `blob` is accepted rather than `File` so ZIP
 * entries and test doubles flow through the identical pipeline; callers with
 * real `File` objects pass them directly (a File is a Blob).
 */
export interface FileInput {
  /** Base file name (used for the frame-name stem and extension check). */
  name: string;
  /**
   * Optional path relative to the import root, including the file name
   * (e.g. `enemies/slime.png`). Its directory part becomes the name prefix.
   */
  relativePath?: string;
  blob: Blob;
}

/** Anything ingestZip can read: Blob, ArrayBuffer, or typed/array view. */
export type ZipInput = Blob | ArrayBuffer | Uint8Array;

/**
 * Adapt a byte view for `Blob` construction. TS's generic typed arrays
 * (Uint8Array<ArrayBufferLike>) are not always assignable to BlobPart, so
 * this is the single sanctioned cast point.
 */
export function toBlobPart(data: Uint8Array): BlobPart {
  return data as unknown as BlobPart;
}