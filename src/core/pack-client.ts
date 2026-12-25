/**
 * Pack client (SPEC §6/§7.6/§8.3): feature-detects the worker path and
 * falls back to the chunked main-thread pipeline when `OffscreenCanvas`
 * is unavailable (worker-reported `offscreen-unsupported`), when pixels
 * are not worker-transportable, or when the worker itself fails to start.
 *
 * Mirrors the WP2 decode-client pattern: typed request/response with an
 * id correlation, injectable worker factory, isolated failures.
 *
 * NOTE on transport: request bitmaps are structured-CLONED (shared)
 * rather than transferred, so the main thread keeps valid pixels if the
 * client must fall back after a worker round-trip. The heavy payload —
 * encoded atlas bytes — is transferred back from the worker as
 * ArrayBuffers (zero-copy), per SPEC §8.3.
 */

import type { DecodedImage } from './decode-client';
import type { AtlasJsonFormat } from './export/json';
import type { PackOptions, PackResult } from './pack';
import { detectOffscreenCanvas, domRenderDeps } from './render/deps';
import { packOnMainThread } from './render/main-thread';
import { rgbaFromImageSource, type PipelineSpriteInput } from './render/pipeline';
import type { RenderDeps, RenderImageFormat } from './render/types';
import type { TrimInfo } from './trim';
import type {
  PackAtlasRequest,
  PackAtlasSuccess,
  PackPipelineErrorCode,
  PackWorkerMessage,
  PackWorkerSprite,
} from '../workers/pack-protocol';

/** Which path produced an atlas set. */
export type PackStrategy = 'worker' | 'main-thread';

/** Feature-detection inputs (injectable for tests). */
export interface PackEnvironment {
  workerSupported: boolean;
  offscreenCanvasSupported: boolean;
}

/** Detect pack capabilities on the given global object. */
export function detectPackEnvironment(globalObj: unknown = globalThis): PackEnvironment {
  const g = globalObj as Record<string, unknown> | null;
  return {
    workerSupported: typeof g?.Worker === 'function',
    offscreenCanvasSupported: detectOffscreenCanvas(globalObj),
  };
}

/** Strategy selection per SPEC §7.6: worker when possible, else fallback. */
export function selectPackStrategy(env: PackEnvironment): PackStrategy {
  return env.workerSupported && env.offscreenCanvasSupported ? 'worker' : 'main-thread';
}

/** Pipeline failure surfaced to the caller (code from the worker protocol). */
export class PackAtlasError extends Error {
  readonly code: PackPipelineErrorCode;

  constructor(code: PackPipelineErrorCode, message: string) {
    super(message);
    this.name = 'PackAtlasError';
    this.code = code;
  }
}

/** One encoded + described atlas (Blob form, for UI/download/ZIP). */
export interface PackAtlasImage {
  number: number;
  width: number;
  height: number;
  imageName: string;
  image: Blob;
  hashJsonName?: string;
  hashJson?: string;
  arrayJsonName?: string;
  arrayJson?: string;
}

/** Per-sprite trim result (same order as the input sources). */
export interface PackAtlasSpriteResult {
  name: string;
  trim: TrimInfo;
  keepOriginalSize: boolean;
}

/** Full result of one `packAtlases` run. */
export interface PackAtlasOutput {
  /** Pure-data packing result (bins, placements, warnings, unplaced). */
  pack: PackResult;
  sprites: PackAtlasSpriteResult[];
  atlases: PackAtlasImage[];
  /** The path that actually produced this output (UI status / debugging). */
  strategy: PackStrategy;
}

/** Options for `packAtlases`. */
export interface PackAtlasOptions {
  /** Packing options (mode, bin size, padding, extrude, scale, …). */
  pack: PackOptions;
  /** Keep trimmed pixels centred at original dimensions (SPEC §5.3). */
  keepOriginalSize?: boolean;
  /** Trim transparent borders (SPEC §5.3); default true. */
  trim?: boolean;
  /** JSON schemas per atlas; default `['hash']` (SPEC §6.2). */
  jsonFormats?: readonly AtlasJsonFormat[];
  /** Atlas image format; default `png` (SPEC §6.1). */
  imageFormat?: RenderImageFormat;
  /** WebP quality 0–1 (ignored for PNG). */
  webpQuality?: number;
  /** Force a strategy; default: feature detection (SPEC §7.6). */
  strategy?: PackStrategy;
  /** Injectable worker factory (tests). */
  workerFactory?: PackWorkerFactory;
  /** Injectable main-thread DOM deps for the fallback path (tests). */
  mainThreadDeps?: RenderDeps;
  /**
   * Injectable yield step for the main-thread fallback (tests / progress
   * reporting); defaults to a rAF-based chunked yield (SPEC §7.6).
   */
  yieldStep?: () => Promise<void>;
}

/** Factory seam so tests (and SSR) can inject a fake worker. */
export type PackWorkerFactory = () => Worker;

/** Default Vite module worker (SPEC §8.3). */
export const defaultPackWorkerFactory: PackWorkerFactory = () =>
  new Worker(new URL('../workers/pack-worker.ts', import.meta.url), {
    type: 'module',
  });

interface PendingPack {
  resolve: (response: PackAtlasSuccess) => void;
  reject: (error: Error) => void;
}

/**
 * Worker-backed pack client: one typed request per atlas set, id-correlated
 * responses, isolated failures.
 */
export class WorkerPackClient {
  #worker: Worker;
  #pending = new Map<number, PendingPack>();
  #nextId = 1;
  #closed = false;

  constructor(factory: PackWorkerFactory = defaultPackWorkerFactory) {
    this.#worker = factory();
    this.#worker.onmessage = (event: MessageEvent<PackWorkerMessage>) => {
      const msg = event.data;
      if (!msg || typeof msg !== 'object' || msg.kind !== 'pack-result') return;
      const pending = this.#pending.get(msg.id);
      if (!pending) return;
      this.#pending.delete(msg.id);
      if (msg.ok) pending.resolve(msg);
      else pending.reject(new PackAtlasError(msg.error.code, msg.error.message));
    };
    this.#worker.onerror = (event: ErrorEvent) => {
      this.#failAll(new Error(`Pack worker error: ${event.message || 'unknown'}`));
    };
  }

  #failAll(error: Error): void {
    for (const pending of this.#pending.values()) pending.reject(error);
    this.#pending.clear();
  }

  /** Run the pack pipeline in the worker. Rejects with PackAtlasError. */
  async pack(
    request: Omit<PackAtlasRequest, 'kind' | 'id'>,
  ): Promise<PackAtlasSuccess> {
    if (this.#closed) {
      throw new PackAtlasError('invalid-input', 'Pack worker is closed');
    }

    const id = this.#nextId;
    this.#nextId += 1;
    const full: PackAtlasRequest = { kind: 'pack-atlas', id, ...request };

    return new Promise<PackAtlasSuccess>((resolve, reject) => {
      this.#pending.set(id, { resolve, reject });
      try {
        // Bitmaps are structured-cloneD (shared), not transferred, so the
        // main thread retains valid pixels for the fallback path.
        this.#worker.postMessage(full);
      } catch (err) {
        this.#pending.delete(id);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  close(): void {
    this.#closed = true;
    this.#failAll(new Error('Pack worker closed'));
    this.#worker.terminate();
  }
}

/** Main-thread fallback path: readback → chunked pipeline (SPEC §7.6). */
async function packViaMainThread(
  sources: readonly DecodedImage[],
  options: PackAtlasOptions,
): Promise<PackAtlasOutput> {
  const deps = options.mainThreadDeps ?? domRenderDeps();
  const inputs: PipelineSpriteInput[] = sources.map((source) => ({
    name: source.name,
    fileName: source.fileName,
    pixels: rgbaFromImageSource(source.pixels, source.width, source.height, deps),
  }));

  const result = await packOnMainThread(inputs, {
    pack: options.pack,
    keepOriginalSize: options.keepOriginalSize,
    trim: options.trim,
    jsonFormats: options.jsonFormats,
    imageFormat: options.imageFormat,
    webpQuality: options.webpQuality,
    deps,
    yieldStep: options.yieldStep,
  });

  return {
    pack: result.pack,
    sprites: result.sprites,
    atlases: result.atlases,
    strategy: 'main-thread',
  };
}

/** Worker path: one request, transferred atlas bytes back. */
async function packViaWorker(
  sources: readonly DecodedImage[],
  options: PackAtlasOptions,
): Promise<PackAtlasOutput> {
  const client = new WorkerPackClient(options.workerFactory ?? defaultPackWorkerFactory);
  try {
    const sprites: PackWorkerSprite[] = sources.map((source, index) => ({
      name: source.name,
      fileName: source.fileName,
      sourceIndex: index,
      pixels: source.pixels as ImageBitmap,
    }));

    const success = await client.pack({
      sprites,
      pack: options.pack,
      keepOriginalSize: options.keepOriginalSize,
      trim: options.trim,
      jsonFormats: options.jsonFormats ? [...options.jsonFormats] : undefined,
      imageFormat: options.imageFormat,
      webpQuality: options.webpQuality,
    });

    return {
      pack: success.pack,
      sprites: success.sprites,
      atlases: success.atlases.map((atlas) => ({
        number: atlas.number,
        width: atlas.width,
        height: atlas.height,
        imageName: atlas.imageName,
        image: new Blob([atlas.image], { type: atlas.imageMime }),
        hashJsonName: atlas.hashJsonName,
        hashJson: atlas.hashJson,
        arrayJsonName: atlas.arrayJsonName,
        arrayJson: atlas.arrayJson,
      })),
      strategy: 'worker',
    };
  } finally {
    client.close();
  }
}

/**
 * Pack + render + encode + describe decoded sprites, preferring the pack
 * worker and falling back to the chunked main-thread path when workers or
 * OffscreenCanvas are unavailable (SPEC §7.6). Deterministic: same input
 * + settings ⇒ identical atlas bytes and JSON (SPEC §5.6).
 */
export async function packAtlases(
  sources: readonly DecodedImage[],
  options: PackAtlasOptions,
): Promise<PackAtlasOutput> {
  const strategy = options.strategy ?? selectPackStrategy(detectPackEnvironment());

  if (strategy === 'main-thread') {
    return packViaMainThread(sources, options);
  }

  try {
    return await packViaWorker(sources, options);
  } catch (err) {
    if (err instanceof PackAtlasError) {
      // The worker probed its own OffscreenCanvas support first (SPEC §7.6).
      if (err.code === 'offscreen-unsupported') {
        return packViaMainThread(sources, options);
      }
      throw err;
    }
    // Transport-level failure (worker start/clone/crash): the main thread
    // is the resilient path — pixels were cloned, so they are still valid.
    return packViaMainThread(sources, options);
  }
}