/**
 * Decode worker (SPEC §4/§8.3): thin typed shell around core functions.
 * Decodes via `createImageBitmap` off the main thread, enforces the
 * per-file size cap, and reports per-file failures without ever throwing
 * across the message boundary. Pixel data is returned as a transferred
 * ImageBitmap (zero-copy).
 */

import type { DecodeRequest, DecodeSuccess, DecodeFailure, WorkerMessage } from './protocol';
import { checkSizeCap } from '../core/ingest/limits';

/**
 * Minimal worker scope typing. `DedicatedWorkerGlobalScope` lives in
 * lib.webworker (not enabled in this tsconfig), so we declare the small
 * surface we use and cast `self` once here.
 */
interface WorkerScope {
  onmessage: ((event: MessageEvent) => void) | null;
  postMessage(message: unknown, transfer?: Transferable[]): void;
}

const ctx = self as unknown as WorkerScope;

ctx.onmessage = (event: MessageEvent): void => {
  const msg = event.data as DecodeRequest | { kind: 'ping' };
  if (msg && typeof msg === 'object' && 'kind' in msg && msg.kind === 'ping') {
    ctx.postMessage({
      kind: 'ready',
      createImageBitmap: typeof createImageBitmap === 'function',
    } satisfies WorkerMessage);
    return;
  }
  void handleDecode(msg as DecodeRequest);
};

async function handleDecode(req: DecodeRequest): Promise<void> {
  let bitmap: ImageBitmap | null = null;
  try {
    if (req.buffer.byteLength === 0) {
      postFailure(req, 'zero-size', `File "${req.fileName}" is zero bytes`);
      return;
    }

    const blob = new Blob([req.buffer], { type: req.mimeType });
    bitmap = await createImageBitmap(blob);

    if (bitmap.width === 0 || bitmap.height === 0) {
      postFailure(req, 'zero-size', `Image "${req.fileName}" decoded to zero dimensions`);
      return;
    }

    const capError = checkSizeCap(bitmap.width, bitmap.height, req.maxSide, req.fileName);
    if (capError) {
      bitmap.close();
      postFailure(req, capError.code, capError.message);
      return;
    }

    const response: DecodeSuccess = {
      kind: 'decode-result',
      id: req.id,
      ok: true,
      name: req.name,
      fileName: req.fileName,
      width: bitmap.width,
      height: bitmap.height,
      bitmap,
    };
    // Transfer the bitmap — no structured clone of pixel memory.
    ctx.postMessage(response, [bitmap]);
    bitmap = null; // ownership transferred
  } catch (err) {
    bitmap?.close();
    postFailure(
      req,
      'decode-failed',
      `Image "${req.fileName}" could not be decoded${err instanceof Error ? `: ${err.message}` : ''}`,
    );
  }
}

function postFailure(
  req: DecodeRequest,
  code: DecodeFailure['error']['code'],
  message: string,
): void {
  ctx.postMessage({
    kind: 'decode-result',
    id: req.id,
    ok: false,
    error: { code, message },
  } satisfies DecodeFailure);
}