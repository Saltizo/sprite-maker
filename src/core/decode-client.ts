/**
 * Decode client (SPEC §4/§8.3): feature-detects the worker `createImageBitmap`
 * path and falls back to main-thread `Image` + `canvas.drawImage` for old
 * Safari (no `createImageBitmap`, e.g. Safari iOS < 15).
 *
 * SVG is the one v1 format `createImageBitmap` cannot rasterise in any
 * browser (it is a vector format), so SVG sources are routed per-file to the
 * main-thread `Image` + `canvas` rasterisation path — at intrinsic size,
 * satisfying SPEC §4 — even when the rest of the batch runs on the worker.
 *
 * The Vite worker pattern `new Worker(new URL(...), { type: 'module' })`
 * keeps the worker bundler-managed. Pixel results are returned as a
 * transferred ImageBitmap on the worker path, or a canvas/ImageBitmap on the
 * fallback path.
 */

import type { SpriteSource, IngestError, IngestErrorCode } from './ingest/types';
import { toBlobPart } from './ingest/types';
import { DEFAULT_MAX_SIDE } from './ingest/types';
import { checkSizeCap } from './ingest/limits';
import { fileExtension } from './ingest/naming';
import type { DecodeRequest, DecodeResponse, WorkerMessage } from '../workers/protocol';

/** Which decode path to use for a given environment. */
export type DecodeStrategy = 'worker' | 'main-thread';

/** Feature-detection inputs (injectable for tests). */
export interface DecodeEnvironment {
  workerSupported: boolean;
  createImageBitmapSupported: boolean;
}

/** Detect decode capabilities on the given global object. */
export function detectDecodeEnvironment(globalObj: unknown = globalThis): DecodeEnvironment {
  const g = globalObj as Record<string, unknown> | null;
  return {
    workerSupported: typeof g?.Worker === 'function',
    createImageBitmapSupported: typeof g?.createImageBitmap === 'function',
  };
}

/**
 * Strategy selection per SPEC §4: prefer the worker `createImageBitmap`
 * path; otherwise decode via Image + canvas on the main thread.
 */
export function selectDecodeStrategy(env: DecodeEnvironment): DecodeStrategy {
  return env.workerSupported && env.createImageBitmapSupported ? 'worker' : 'main-thread';
}

/**
 * Does this source need the main-thread `Image` + `canvas` rasterisation
 * path? SVG does: `createImageBitmap` rejects SVG blobs in every browser,
 * while `Image` + `canvas.drawImage` rasterises them at intrinsic size
 * (SPEC §4). Matched by MIME type or by file extension (ZIP entries and
 * some drop paths may lack one of the two). Pure — no DOM required.
 */
export function isSvgSource(mimeType: string, fileName: string): boolean {
  return mimeType === 'image/svg+xml' || fileExtension(fileName) === 'svg';
}

/** Map an unknown decode rejection to the batch-level per-file error shape. */
function asIngestError(reason: unknown, source: SpriteSource): IngestError {
  if (reason instanceof DecodeError) return reason.toIngestError();
  return {
    code: 'decode-failed',
    message: reason instanceof Error ? reason.message : String(reason),
    fileName: source.fileName,
  };
}

/** A successfully decoded sprite. `pixels` is ready for atlas compositing. */
export interface DecodedImage {
  name: string;
  fileName: string;
  width: number;
  height: number;
  /** ImageBitmap (worker path / modern fallback) or a canvas (old Safari). */
  pixels: ImageBitmap | CanvasImageSource;
}

/** Per-file decode failure (isolated; never aborts a batch). */
export class DecodeError extends Error {
  readonly code: IngestErrorCode;
  readonly fileName: string;
  readonly spriteName?: string;

  constructor(code: IngestErrorCode, message: string, fileName: string, spriteName?: string) {
    super(message);
    this.name = 'DecodeError';
    this.code = code;
    this.fileName = fileName;
    this.spriteName = spriteName;
  }

  /** Convert to the ingest-level error shape for batch reporting. */
  toIngestError(): IngestError {
    return { code: this.code, message: this.message, fileName: this.fileName };
  }
}

/** Factory seam so tests (and SSR) can inject a fake worker. */
export type WorkerFactory = () => Worker;

/** Default Vite module worker (SPEC §8.3, first-class Vite worker support). */
export const defaultWorkerFactory: WorkerFactory = () =>
  new Worker(new URL('../workers/decode-worker.ts', import.meta.url), {
    type: 'module',
  });

interface PendingDecode {
  resolve: (response: DecodeResponse) => void;
  reject: (error: Error) => void;
}

/**
 * Worker-backed decode client: sends typed requests with a transferred
 * ArrayBuffer, receives results with a transferred ImageBitmap.
 */
export class WorkerDecodeClient {
  #worker: Worker;
  #pending = new Map<number, PendingDecode>();
  #nextId = 1;
  #closed = false;

  constructor(factory: WorkerFactory = defaultWorkerFactory) {
    this.#worker = factory();
    this.#worker.onmessage = (event: MessageEvent<WorkerMessage>) => {
      const msg = event.data;
      if (!msg || typeof msg !== 'object' || msg.kind !== 'decode-result') return;
      const pending = this.#pending.get(msg.id);
      if (!pending) return;
      this.#pending.delete(msg.id);
      pending.resolve(msg);
    };
    this.#worker.onerror = (event: ErrorEvent) => {
      this.#failAll(new Error(`Decode worker error: ${event.message || 'unknown'}`));
    };
  }

  #failAll(error: Error): void {
    for (const pending of this.#pending.values()) pending.reject(error);
    this.#pending.clear();
  }

  /** Decode one sprite source in the worker. Rejects with DecodeError per file. */
  async decode(source: SpriteSource, maxSide: number = DEFAULT_MAX_SIDE): Promise<DecodedImage> {
    if (this.#closed) throw new DecodeError('decode-failed', 'Worker is closed', source.fileName);

    const id = this.#nextId;
    this.#nextId += 1;

    // Transfer the byte buffer zero-copy when it is already an exact view.
    const exact =
      source.data.byteOffset === 0 &&
      source.data.byteLength === source.data.buffer.byteLength;
    const buffer = exact ? source.data.buffer : source.data.slice().buffer;

    const request: DecodeRequest = {
      kind: 'decode',
      id,
      name: source.name,
      fileName: source.fileName,
      buffer: buffer as ArrayBuffer,
      mimeType: source.mimeType,
      maxSide,
    };

    const response = await new Promise<DecodeResponse>((resolve, reject) => {
      this.#pending.set(id, { resolve, reject });
      this.#worker.postMessage(request, [buffer as ArrayBuffer]);
    });

    if (!response.ok) {
      throw new DecodeError(
        response.error.code,
        response.error.message,
        source.fileName,
        source.name,
      );
    }
    return {
      name: response.name,
      fileName: response.fileName,
      width: response.width,
      height: response.height,
      pixels: response.bitmap,
    };
  }

  close(): void {
    this.#closed = true;
    this.#failAll(new Error('Decode worker closed'));
    this.#worker.terminate();
  }
}

/** Injectable DOM seams for the main-thread fallback (tests/SSR). */
export interface MainThreadDecodeDeps {
  createObjectURL: (blob: Blob) => string;
  revokeObjectURL: (url: string) => void;
  createImage: () => HTMLImageElement;
  createCanvas: (width: number, height: number) => HTMLCanvasElement;
  createImageBitmapFromCanvas?: (canvas: HTMLCanvasElement) => Promise<ImageBitmap>;
}

/** Real-DOM dependency bundle for the fallback path. */
export function defaultMainThreadDeps(): MainThreadDecodeDeps {
  const urlApi = URL as unknown as {
    createObjectURL?: (blob: Blob) => string;
    revokeObjectURL?: (url: string) => void;
  };
  return {
    createObjectURL: (blob) => urlApi.createObjectURL?.(blob) ?? '',
    revokeObjectURL: (url) => urlApi.revokeObjectURL?.(url),
    createImage: () => document.createElement('img'),
    createCanvas: (width, height) => {
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      return canvas;
    },
    createImageBitmapFromCanvas:
      typeof createImageBitmap === 'function'
        ? (canvas) => createImageBitmap(canvas)
        : undefined,
  };
}

/**
 * Main-thread fallback decode (SPEC §4): `Image` + `canvas.drawImage`,
 * for browsers without `createImageBitmap` in a worker (old Safari).
 * Rejects with DecodeError per file; callers isolate failures.
 */
export async function decodeOnMainThread(
  source: SpriteSource,
  maxSide: number = DEFAULT_MAX_SIDE,
  deps: MainThreadDecodeDeps = defaultMainThreadDeps(),
): Promise<DecodedImage> {
  if (source.data.byteLength === 0) {
    throw new DecodeError('zero-size', `File "${source.fileName}" is zero bytes`, source.fileName, source.name);
  }

  const url = deps.createObjectURL(new Blob([toBlobPart(source.data)], { type: source.mimeType }));
  try {
    const img = deps.createImage();
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () =>
        reject(new DecodeError('decode-failed', `Image "${source.fileName}" could not be loaded`, source.fileName, source.name));
      img.src = url;
    });

    const width = img.naturalWidth || img.width;
    const height = img.naturalHeight || img.height;
    if (width === 0 || height === 0) {
      throw new DecodeError('zero-size', `Image "${source.fileName}" decoded to zero dimensions`, source.fileName, source.name);
    }

    const capError = checkSizeCap(width, height, maxSide, source.fileName);
    if (capError) {
      throw new DecodeError(capError.code, capError.message, source.fileName, source.name);
    }

    const canvas = deps.createCanvas(width, height);
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new DecodeError('decode-failed', `Canvas 2D context unavailable for "${source.fileName}"`, source.fileName, source.name);
    }
    ctx.drawImage(img, 0, 0);

    let pixels: ImageBitmap | CanvasImageSource = canvas;
    if (deps.createImageBitmapFromCanvas) {
      try {
        pixels = await deps.createImageBitmapFromCanvas(canvas);
      } catch {
        // Keep the canvas — still valid for compositing.
      }
    }

    return { name: source.name, fileName: source.fileName, width, height, pixels };
  } finally {
    deps.revokeObjectURL(url);
  }
}

/** Yield to the event loop so the main-thread fallback keeps the UI responsive (SPEC §7.6). */
function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

export interface DecodeBatchOptions {
  /** Per-file pixel cap per side (default 8192, SPEC §4). */
  maxSide?: number;
  /** Force a strategy; default: feature detection (SPEC §4). */
  strategy?: DecodeStrategy;
  /** Injectable worker factory (tests). */
  workerFactory?: WorkerFactory;
  /** Injectable main-thread DOM seams (tests). */
  mainThreadDeps?: MainThreadDecodeDeps;
}

export interface DecodeBatchResult {
  decoded: DecodedImage[];
  errors: IngestError[];
}

/**
 * Decode a batch of sprite sources with per-file error isolation: one bad
 * file never aborts the rest (SPEC §4/J6). Main-thread decoding yields
 * between files so the UI stays responsive.
 */
export async function decodeBatch(
  sources: readonly SpriteSource[],
  options: DecodeBatchOptions = {},
): Promise<DecodeBatchResult> {
  const maxSide = options.maxSide ?? DEFAULT_MAX_SIDE;
  const strategy =
    options.strategy ?? selectDecodeStrategy(detectDecodeEnvironment());
  const decoded: DecodedImage[] = [];
  const errors: IngestError[] = [];

  if (strategy === 'worker') {
    // Per-file routing (SPEC §4 + review D1): SVG sources always take the
    // main-thread `Image` + `canvas` rasterisation path — even when the rest
    // of the batch runs on the worker — because `createImageBitmap` cannot
    // rasterise SVG. The size cap and per-file error isolation apply to the
    // rasterised result exactly as on the worker path.
    const workerIndexes: number[] = [];
    const svgIndexes: number[] = [];
    sources.forEach((source, index) => {
      if (isSvgSource(source.mimeType, source.fileName)) svgIndexes.push(index);
      else workerIndexes.push(index);
    });

    type Slot = { kind: 'decoded'; image: DecodedImage } | { kind: 'error'; error: IngestError };
    const slots: Array<Slot | undefined> = new Array(sources.length);

    // SVG first: sequential + yielding keeps the UI responsive, exactly like
    // the pure main-thread strategy below.
    for (const index of svgIndexes) {
      const source = sources[index];
      try {
        slots[index] = {
          kind: 'decoded',
          image: await decodeOnMainThread(
            source,
            maxSide,
            options.mainThreadDeps ?? defaultMainThreadDeps(),
          ),
        };
      } catch (err) {
        slots[index] = { kind: 'error', error: asIngestError(err, source) };
      }
      await yieldToEventLoop();
    }

    // No worker is spawned at all for an all-SVG batch.
    if (workerIndexes.length > 0) {
      const client = new WorkerDecodeClient(options.workerFactory ?? defaultWorkerFactory);
      try {
        const settled = await Promise.allSettled(
          workerIndexes.map((index) => client.decode(sources[index], maxSide)),
        );
        settled.forEach((result, position) => {
          const index = workerIndexes[position];
          if (result.status === 'fulfilled') {
            slots[index] = { kind: 'decoded', image: result.value };
          } else {
            slots[index] = { kind: 'error', error: asIngestError(result.reason, sources[index]) };
          }
        });
      } finally {
        client.close();
      }
    }

    // Assemble in source order so the batch result stays deterministic.
    for (const slot of slots) {
      if (!slot) continue;
      if (slot.kind === 'decoded') decoded.push(slot.image);
      else errors.push(slot.error);
    }
    return { decoded, errors };
  }

  for (const source of sources) {
    try {
      decoded.push(
        await decodeOnMainThread(source, maxSide, options.mainThreadDeps ?? defaultMainThreadDeps()),
      );
    } catch (err) {
      errors.push(asIngestError(err, source));
    }
    await yieldToEventLoop();
  }
  return { decoded, errors };
}