/**
 * Pack worker (SPEC §6/§7.6/§8.3): runs the full pack pipeline off the
 * main thread — trim → pack → composite (OffscreenCanvas) → encode →
 * TexturePacker JSON metadata. Decoded bitmaps arrive as transferred
 * ImageBitmaps; encoded atlas bytes leave as transferred ArrayBuffers.
 *
 * Feature detection (SPEC §7.6): when `OffscreenCanvas` is unavailable in
 * the worker (old Safari), the worker reports `offscreen-unsupported` and
 * the client falls back to the chunked main-thread path.
 */

import {
  detectOffscreenCanvas,
  offscreenRenderDeps,
} from '../core/render/deps';
import {
  imageExtension,
  rgbaFromImageSource,
  runPackPipeline,
  type PipelineSpriteInput,
} from '../core/render/pipeline';
import type { RgbaImage } from '../core/trim';
import type {
  PackAtlasFailure,
  PackAtlasRequest,
  PackAtlasSuccess,
  PackPingRequest,
  PackWorkerAtlas,
  PackWorkerMessage,
  PackWorkerProgress,
} from './pack-protocol';

/**
 * Minimal worker scope typing. `DedicatedWorkerGlobalScope` lives in
 * lib.webworker (not enabled in this tsconfig), so we declare the small
 * surface we use and cast `self` once here (same pattern as decode-worker).
 */
interface WorkerScope {
  onmessage: ((event: MessageEvent) => void) | null;
  postMessage(message: unknown, transfer?: Transferable[]): void;
}

const ctx = self as unknown as WorkerScope;

ctx.onmessage = (event: MessageEvent): void => {
  const msg = event.data as PackAtlasRequest | PackPingRequest;
  if (msg && typeof msg === 'object' && 'kind' in msg && msg.kind === 'ping') {
    ctx.postMessage({
      kind: 'pack-ready',
      offscreenCanvas: detectOffscreenCanvas(),
    } satisfies PackWorkerMessage);
    return;
  }
  void handlePack(msg as PackAtlasRequest);
};

async function handlePack(req: PackAtlasRequest): Promise<void> {
  const bitmaps: ImageBitmap[] = [];
  try {
    // Feature detection first (SPEC §7.6): let the client fall back.
    if (!detectOffscreenCanvas()) {
      postFailure(
        req,
        'offscreen-unsupported',
        'OffscreenCanvas is unavailable in this worker; the client should use the main-thread fallback',
      );
      return;
    }

    if (!req || !Array.isArray(req.sprites)) {
      postFailure(req, 'invalid-input', 'pack-atlas request is missing its sprite list');
      return;
    }

    // Pixel readback: ImageBitmap → RGBA, still off the main thread.
    const deps = offscreenRenderDeps();
    const inputs: PipelineSpriteInput[] = req.sprites.map((sprite) => {
      bitmaps.push(sprite.pixels);
      const pixels: RgbaImage = rgbaFromImageSource(
        sprite.pixels,
        sprite.pixels.width,
        sprite.pixels.height,
        deps,
      );
      return {
        name: sprite.name,
        fileName: sprite.fileName,
        pixels,
      };
    });

    const result = await runPackPipeline(
      inputs,
      {
        pack: req.pack,
        keepOriginalSize: req.keepOriginalSize,
        trim: req.trim,
        jsonFormats: req.jsonFormats,
        imageFormat: req.imageFormat,
        webpQuality: req.webpQuality,
        // WP7: incremental progress back to the main thread (id-correlated,
        // additive protocol kind). Small plain objects — cheap to post per
        // work unit even for large sets.
        onProgress: (phase, completed, total) => {
          ctx.postMessage({
            kind: 'pack-progress',
            id: req.id,
            phase,
            completed,
            total,
          } satisfies PackWorkerProgress);
        },
      },
      deps,
    );

    // Encoded blobs leave as transferred ArrayBuffers (zero-copy).
    const atlases: PackWorkerAtlas[] = [];
    const transfers: ArrayBuffer[] = [];
    for (const atlas of result.atlases) {
      const buffer = await atlas.image.arrayBuffer();
      transfers.push(buffer);
      atlases.push({
        number: atlas.number,
        width: atlas.width,
        height: atlas.height,
        imageName: atlas.imageName,
        image: buffer,
        imageMime: `image/${imageExtension(req.imageFormat ?? 'png')}`,
        hashJsonName: atlas.hashJsonName,
        hashJson: atlas.hashJson,
        arrayJsonName: atlas.arrayJsonName,
        arrayJson: atlas.arrayJson,
      });
    }

    const response: PackAtlasSuccess = {
      kind: 'pack-result',
      id: req.id,
      ok: true,
      pack: result.pack,
      sprites: result.sprites,
      atlases,
    };
    ctx.postMessage(response, transfers);
  } catch (err) {
    postFailure(
      req,
      'render-failed',
      `Atlas rendering failed${err instanceof Error ? `: ${err.message}` : ''}`,
    );
  } finally {
    // Release the decoded bitmaps once compositing consumed them.
    for (const bitmap of bitmaps) bitmap.close();
  }
}

function postFailure(
  req: PackAtlasRequest,
  code: PackAtlasFailure['error']['code'],
  message: string,
): void {
  ctx.postMessage({
    kind: 'pack-result',
    id: req?.id ?? -1,
    ok: false,
    error: { code, message },
  } satisfies PackAtlasFailure);
}