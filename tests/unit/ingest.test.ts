/**
 * Ingest pipeline tests (SPEC §4): naming/dedupe/folder prefixes, ZIP
 * import, per-file error isolation, size cap, and the decode-worker
 * protocol + fallback selection (acceptance criteria 1, 2, 4).
 */

import { describe, expect, it, vi } from 'vitest';
import JSZip from 'jszip';
import {
  sanitizeName,
  buildFrameName,
  fileStem,
  fileExtension,
  NameRegistry,
} from '../../src/core/ingest/naming';
import { checkSizeCap, guessMimeType, isAllowedImage } from '../../src/core/ingest/limits';
import {
  normalizeFileInputs,
  ingestFiles,
  ingestZip,
  MAX_ZIP_DEPTH,
} from '../../src/core/ingest/ingest';
import {
  collectFromEntryTree,
  collectEntriesFromDataTransfer,
  directoryPickerSupported,
  type DirectoryEntryLike,
  type EntryLike,
  type FileEntryLike,
} from '../../src/core/ingest/acquisition';
import {
  detectDecodeEnvironment,
  selectDecodeStrategy,
  isSvgSource,
  decodeOnMainThread,
  decodeBatch,
  WorkerDecodeClient,
  DecodeError,
  type MainThreadDecodeDeps,
} from '../../src/core/decode-client';
import type { SpriteSource } from '../../src/core/ingest/types';
import type { DecodeRequest, DecodeResponse, WorkerMessage } from '../../src/workers/protocol';

function pngFile(name: string, bytes = 8): File {
  return new File([new Uint8Array(bytes)], name, { type: 'image/png' });
}

function source(name: string, bytes = 4): SpriteSource {
  return {
    name,
    fileName: `${name}.png`,
    relativePath: `${name}.png`,
    mimeType: 'image/png',
    size: bytes,
    data: new Uint8Array(bytes),
  };
}

/**
 * Fake decode worker: records requests, answers them via `respond`.
 * With `autoRespond`, every posted request gets a success reply on the
 * microtask queue (for decodeBatch tests that only care about routing).
 */
class FakeWorker {
  onmessage: ((event: MessageEvent<WorkerMessage>) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  readonly sent: Array<{ request: DecodeRequest; transfer: ArrayBuffer[] }> = [];
  terminated = false;
  autoRespond: boolean;

  constructor(autoRespond = false) {
    this.autoRespond = autoRespond;
  }

  postMessage(request: DecodeRequest, transfer: ArrayBuffer[]): void {
    this.sent.push({ request, transfer });
    if (!this.autoRespond) return;
    queueMicrotask(() => {
      this.respond({
        kind: 'decode-result',
        id: request.id,
        ok: true,
        name: request.name,
        fileName: request.fileName,
        width: 2,
        height: 2,
        bitmap: {} as ImageBitmap,
      });
    });
  }

  terminate(): void {
    this.terminated = true;
  }

  respond(response: DecodeResponse): void {
    this.onmessage?.(new MessageEvent('message', { data: response }));
  }
}

/** Minimal `<img>` stand-in: resolves (or fails) asynchronously on `src`. */
class FakeImage {
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  naturalWidth: number;
  naturalHeight: number;
  #src = '';
  #failLoad: boolean;

  constructor(width: number, height: number, failLoad = false) {
    this.naturalWidth = width;
    this.naturalHeight = height;
    this.#failLoad = failLoad;
  }

  set src(value: string) {
    this.#src = value;
    queueMicrotask(() => {
      if (this.#failLoad) this.onerror?.();
      else this.onload?.();
    });
  }

  get src(): string {
    return this.#src;
  }
}

function fakeDeps(image: FakeImage, drawImage = vi.fn()): MainThreadDecodeDeps & { drawImage: ReturnType<typeof vi.fn> } {
  const canvas = {
    width: image.naturalWidth,
    height: image.naturalHeight,
    getContext: () => ({ drawImage }),
  };
  return {
    createObjectURL: vi.fn(() => 'blob:fake'),
    revokeObjectURL: vi.fn(),
    createImage: () => image as unknown as HTMLImageElement,
    createCanvas: (width, height) => {
      canvas.width = width;
      canvas.height = height;
      return canvas as unknown as HTMLCanvasElement;
    },
    // No createImageBitmapFromCanvas: old-Safari shape → canvas pixels.
    drawImage,
  };
}

describe('naming rules (SPEC §4)', () => {
  it('uses the filename stem as the frame name', () => {
    expect(fileStem('slime.png')).toBe('slime');
    expect(fileStem('slime')).toBe('slime');
    expect(fileStem('hero.idle.0.png')).toBe('hero.idle.0');
    expect(fileExtension('SLIME.PNG')).toBe('png');
  });

  it('sanitizes filesystem-unsafe characters', () => {
    expect(sanitizeName('we<ird:name*.png'.replace('.png', ''))).toBe('we_ird_name_');
    expect(sanitizeName('a/b\\c|d?e')).toBe('a_b_c_d_e');
    expect(sanitizeName('  spaced  ')).toBe('spaced');
    expect(sanitizeName('...')).toBe('sprite');
    expect(sanitizeName('')).toBe('sprite');
  });

  it('builds folder-prefixed names (enemies/slime_0 style)', () => {
    expect(buildFrameName('slime.png', 'enemies/slime.png')).toBe('enemies/slime');
    expect(buildFrameName('slime.png', 'a/b/c/slime.png')).toBe('a/b/c/slime');
    expect(buildFrameName('slime.png')).toBe('slime');
    // Unsafe characters in folder segments are sanitized too.
    expect(buildFrameName('hero.png', 'bad<dir>x/hero.png')).toBe('bad_dir_x/hero');
  });

  it('dedupes with numeric suffixes on collision', () => {
    const registry = new NameRegistry();
    expect(registry.allocate('hero')).toBe('hero');
    expect(registry.allocate('hero')).toBe('hero-1');
    expect(registry.allocate('hero')).toBe('hero-2');
    expect(registry.allocate('villain')).toBe('villain');
    expect(registry.allocate('hero-1')).toBe('hero-1-1');
  });

  it('dedupes identical names across folders via prefix + suffix', () => {
    expect(buildFrameName('slime.png', 'enemies/slime.png')).not.toBe(
      buildFrameName('slime.png', 'heroes/slime.png'),
    );
  });
});

describe('limits (SPEC §4)', () => {
  it('checkSizeCap passes at exactly the cap', () => {
    expect(checkSizeCap(8192, 8192, 8192)).toBeNull();
    expect(checkSizeCap(100, 8192, 8192)).toBeNull();
  });

  it('checkSizeCap reports a clear per-file error beyond the cap', () => {
    const err = checkSizeCap(10000, 204, 8192, 'big.png');
    expect(err).not.toBeNull();
    expect(err?.code).toBe('size-cap-exceeded');
    expect(err?.message).toContain('10000');
    expect(err?.message).toContain('8192');
    expect(err?.fileName).toBe('big.png');
  });

  it('checkSizeCap honours a configurable cap', () => {
    expect(checkSizeCap(2049, 10, 2048)?.code).toBe('size-cap-exceeded');
    expect(checkSizeCap(2048, 10, 2048)).toBeNull();
  });

  it('isAllowedImage accepts v1 formats by extension or image MIME', () => {
    expect(isAllowedImage('a.png', '')).toBe(true);
    expect(isAllowedImage('a.JPG', '')).toBe(true);
    expect(isAllowedImage('a.webp', '')).toBe(true);
    expect(isAllowedImage('a.svg', '')).toBe(true);
    expect(isAllowedImage('a.txt', 'text/plain')).toBe(false);
    expect(isAllowedImage('a.bin', 'application/octet-stream')).toBe(false);
    expect(isAllowedImage('a.bin', 'image/png')).toBe(true);
  });

  it('isAllowedImage accepts AVIF (review D4: advertised by picker + copy)', () => {
    // By extension (ZIP entries carry no MIME) and by MIME type.
    expect(isAllowedImage('a.avif', '')).toBe(true);
    expect(isAllowedImage('a.AVIF', '')).toBe(true);
    expect(isAllowedImage('anything.bin', 'image/avif')).toBe(true);
  });

  it('guessMimeType maps v1 extensions', () => {
    expect(guessMimeType('a.png')).toBe('image/png');
    expect(guessMimeType('a.JPEG')).toBe('image/jpeg');
    expect(guessMimeType('a.svg')).toBe('image/svg+xml');
    expect(guessMimeType('a.avif')).toBe('image/avif');
    expect(guessMimeType('a.zip')).toBe('application/octet-stream');
  });
});

describe('normalizeFileInputs', () => {
  it('normalizes valid files into sprite sources', async () => {
    const batch = await normalizeFileInputs([
      { name: 'hero.png', blob: pngFile('hero.png') },
    ]);
    expect(batch.errors).toHaveLength(0);
    expect(batch.sources).toHaveLength(1);
    expect(batch.sources[0].name).toBe('hero');
    expect(batch.sources[0].size).toBe(8);
    expect(batch.sources[0].mimeType).toBe('image/png');
  });

  it('applies folder prefixes and dedupes across the batch', async () => {
    const batch = await normalizeFileInputs([
      { name: 'slime.png', relativePath: 'enemies/slime.png', blob: pngFile('slime.png') },
      { name: 'slime.png', relativePath: 'heroes/slime.png', blob: pngFile('slime.png') },
      { name: 'slime.png', blob: pngFile('slime.png') },
      { name: 'slime.png', blob: pngFile('slime.png', 12) },
    ]);
    expect(batch.sources.map((s) => s.name)).toEqual([
      'enemies/slime',
      'heroes/slime',
      'slime',
      'slime-1',
    ]);
    expect(batch.errors).toHaveLength(0);
  });

  it('reports zero-size and non-image files as per-file errors without aborting', async () => {
    const batch = await ingestFiles([
      pngFile('good.png'),
      new File([], 'empty.png', { type: 'image/png' }),
      new File([new TextEncoder().encode('hello')], 'notes.txt', { type: 'text/plain' }),
    ]);
    expect(batch.sources).toHaveLength(1);
    expect(batch.sources[0].name).toBe('good');
    expect(batch.errors.map((e) => e.code)).toEqual(['zero-size', 'non-image']);
  });

  it('ingestFiles maps real File objects including webkitRelativePath', async () => {
    const file = pngFile('slime.png');
    Object.defineProperty(file, 'webkitRelativePath', { value: 'enemies/slime.png' });
    const batch = await ingestFiles([file]);
    expect(batch.sources[0].name).toBe('enemies/slime');
  });
});

describe('ingestZip', () => {
  async function makeZip(): Promise<Uint8Array> {
    const zip = new JSZip();
    zip.file('hero.png', new Uint8Array([1, 2, 3, 4]));
    zip.file('enemies/slime.png', new Uint8Array([5, 6, 7, 8]));
    zip.file('notes/readme.txt', 'not an image');
    const ab = await zip.generateAsync({ type: 'arraybuffer' });
    return new Uint8Array(ab);
  }

  it('unpacks image entries through the same naming pipeline', async () => {
    const batch = await ingestZip(await makeZip());
    expect(batch.sources.map((s) => s.name).sort()).toEqual([
      'enemies/slime',
      'hero',
    ]);
    // Non-image entries are skipped gracefully with an error.
    expect(batch.errors).toHaveLength(1);
    expect(batch.errors[0].code).toBe('non-image');
    expect(batch.errors[0].fileName).toBe('readme.txt');
  });

  it('dedupes names colliding across ZIP folders', async () => {
    const zip = new JSZip();
    zip.file('a/slime.png', new Uint8Array([1]));
    zip.file('b/slime.png', new Uint8Array([2]));
    zip.file('slime.png', new Uint8Array([3]));
    const ab = await zip.generateAsync({ type: 'arraybuffer' });
    const batch = await ingestZip(new Uint8Array(ab));
    expect(batch.sources.map((s) => s.name).sort()).toEqual([
      'a/slime',
      'b/slime',
      'slime',
    ]);
    expect(batch.errors).toHaveLength(0);
  });

  it('recurses into nested ZIPs with shared dedupe', async () => {
    const inner = new JSZip();
    inner.file('nested.png', new Uint8Array([9]));
    const innerAb = await inner.generateAsync({ type: 'arraybuffer' });

    const outer = new JSZip();
    outer.file('wrap.zip', new Uint8Array(innerAb));
    outer.file('top.png', new Uint8Array([1]));
    const outerAb = await outer.generateAsync({ type: 'arraybuffer' });

    const batch = await ingestZip(new Uint8Array(outerAb));
    expect(batch.sources.map((s) => s.name).sort()).toEqual([
      'top',
      'wrap.zip/nested',
    ]);
    expect(batch.errors).toHaveLength(0);
  });

  it('reports an error when nesting exceeds the depth limit', async () => {
    // Build MAX_ZIP_DEPTH + 1 levels of nested ZIPs.
    let level = new JSZip();
    level.file('leaf.png', new Uint8Array([1]));
    for (let depth = 0; depth < MAX_ZIP_DEPTH + 1; depth += 1) {
      const wrapper = new JSZip();
      wrapper.file(`level${depth}.zip`, new Uint8Array(await level.generateAsync({ type: 'arraybuffer' })));
      level = wrapper;
    }
    const ab = await level.generateAsync({ type: 'arraybuffer' });
    const batch = await ingestZip(new Uint8Array(ab));
    expect(batch.errors.some((e) => e.code === 'zip-depth-exceeded')).toBe(true);
  });

  it('rejects invalid archives with a single zip-error, never throwing', async () => {
    const batch = await ingestZip(new Uint8Array([1, 2, 3, 4, 5]));
    expect(batch.sources).toHaveLength(0);
    expect(batch.errors).toHaveLength(1);
    expect(batch.errors[0].code).toBe('zip-error');
  });
});

describe('acquisition (drag-drop & folders)', () => {
  function fakeFileEntry(name: string, file: File): FileEntryLike {
    return {
      name,
      isFile: true,
      isDirectory: false,
      file: (success) => success(file),
    };
  }

  function fakeDirEntry(name: string, children: EntryLike[]): DirectoryEntryLike {
    let delivered = false;
    return {
      name,
      isFile: false,
      isDirectory: true,
      readEntries: (success) => {
        if (delivered) {
          success([]);
          return;
        }
        delivered = true;
        success(children);
      },
    };
  }

  it('recurses webkit entry trees into prefixed FileInputs', async () => {
    const tree = fakeDirEntry('enemies', [
      fakeFileEntry('slime.png', pngFile('slime.png')),
      fakeDirEntry('bosses', [fakeFileEntry('dragon.png', pngFile('dragon.png'))]),
    ]);
    const inputs = await collectFromEntryTree(tree);
    expect(inputs.map((i) => i.relativePath).sort()).toEqual([
      'enemies/bosses/dragon.png',
      'enemies/slime.png',
    ]);
  });

  it('extracts entries from a DataTransfer-like drop event', async () => {
    const dt = {
      items: {
        length: 2,
        0: {
          kind: 'file',
          webkitGetAsEntry: () => fakeDirEntry('folder', [fakeFileEntry('a.png', pngFile('a.png'))]),
        },
        1: {
          kind: 'file',
          getAsFile: () => pngFile('b.png'),
        },
      },
    };
    const inputs = await collectEntriesFromDataTransfer(dt);
    expect(inputs.map((i) => i.name).sort()).toEqual(['a.png', 'b.png']);
    expect(inputs.find((i) => i.name === 'a.png')?.relativePath).toBe('folder/a.png');
  });

  it('falls back to dt.files when entries are unavailable', async () => {
    const inputs = await collectEntriesFromDataTransfer({
      files: [pngFile('fallback.png')],
    });
    expect(inputs).toHaveLength(1);
    expect(inputs[0].name).toBe('fallback.png');
  });

  it('directoryPickerSupported detects showDirectoryPicker', () => {
    expect(directoryPickerSupported({})).toBe(false);
    expect(directoryPickerSupported({ showDirectoryPicker: () => Promise.resolve({}) })).toBe(true);
  });
});

describe('decode strategy selection (SPEC §4)', () => {
  it('detects capabilities from an injectable global', () => {
    expect(
      detectDecodeEnvironment({ Worker: function Worker() {}, createImageBitmap: function f() {} }),
    ).toEqual({ workerSupported: true, createImageBitmapSupported: true });
    expect(
      detectDecodeEnvironment({ Worker: function Worker() {} }),
    ).toEqual({ workerSupported: true, createImageBitmapSupported: false });
    expect(detectDecodeEnvironment({})).toEqual({
      workerSupported: false,
      createImageBitmapSupported: false,
    });
  });

  it('prefers the worker path, falls back to main-thread otherwise', () => {
    expect(
      selectDecodeStrategy({ workerSupported: true, createImageBitmapSupported: true }),
    ).toBe('worker');
    // Old Safari: no createImageBitmap anywhere → main-thread fallback.
    expect(
      selectDecodeStrategy({ workerSupported: true, createImageBitmapSupported: false }),
    ).toBe('main-thread');
    expect(
      selectDecodeStrategy({ workerSupported: false, createImageBitmapSupported: true }),
    ).toBe('main-thread');
    expect(
      selectDecodeStrategy({ workerSupported: false, createImageBitmapSupported: false }),
    ).toBe('main-thread');
  });
});

describe('worker decode protocol', () => {
  it('sends a typed request with a transferable buffer and maps the response', async () => {
    const worker = new FakeWorker();
    const client = new WorkerDecodeClient(() => worker as unknown as Worker);
    const src = source('hero');

    const pending = client.decode(src, 4096);
    expect(worker.sent).toHaveLength(1);
    const { request, transfer } = worker.sent[0];
    expect(request.kind).toBe('decode');
    expect(request.name).toBe('hero');
    expect(request.maxSide).toBe(4096);
    expect(request.mimeType).toBe('image/png');
    expect(transfer).toContain(request.buffer);

    worker.respond({
      kind: 'decode-result',
      id: request.id,
      ok: true,
      name: 'hero',
      fileName: 'hero.png',
      width: 64,
      height: 64,
      bitmap: {} as ImageBitmap,
    });
    const decoded = await pending;
    expect(decoded).toMatchObject({ name: 'hero', width: 64, height: 64 });
    client.close();
    expect(worker.terminated).toBe(true);
  });

  it('surfaces worker-reported per-file failures as DecodeError', async () => {
    const worker = new FakeWorker();
    const client = new WorkerDecodeClient(() => worker as unknown as Worker);
    const src = source('big');

    const pending = client.decode(src);
    const { request } = worker.sent[0];
    worker.respond({
      kind: 'decode-result',
      id: request.id,
      ok: false,
      error: { code: 'size-cap-exceeded', message: 'Image is 9000×10 px, exceeding the per-file cap of 8192 px per side' },
    });

    const error: unknown = await pending.catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DecodeError);
    expect((error as DecodeError).code).toBe('size-cap-exceeded');
    expect((error as DecodeError).fileName).toBe('big.png');
    client.close();
  });

  it('decodeBatch isolates per-file failures across the whole batch', async () => {
    const worker = new FakeWorker();
    const factory = () => worker as unknown as Worker;
    const sources = [source('ok1'), source('bad'), source('ok2')];

    const batchPromise = decodeBatch(sources, { strategy: 'worker', workerFactory: factory });
    // Respond out of order to prove id-based correlation.
    const responses: DecodeResponse[] = worker.sent.map(({ request }) =>
      request.name === 'bad'
        ? {
            kind: 'decode-result' as const,
            id: request.id,
            ok: false as const,
            error: { code: 'decode-failed' as const, message: 'corrupt' },
          }
        : {
            kind: 'decode-result' as const,
            id: request.id,
            ok: true as const,
            name: request.name,
            fileName: request.fileName,
            width: 2,
            height: 2,
            bitmap: {} as ImageBitmap,
          },
    );
    for (const response of [...responses].reverse()) {
      worker.respond(response);
    }

    const result = await batchPromise;
    expect(result.decoded.map((d) => d.name)).toEqual(['ok1', 'ok2']);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0].code).toBe('decode-failed');
  });
});

describe('main-thread fallback (old Safari path)', () => {
  it('decodes via Image + canvas and returns the canvas as pixels', async () => {
    const deps = fakeDeps(new FakeImage(32, 16));
    const decoded = await decodeOnMainThread(source('hero'), 8192, deps);
    expect(decoded).toMatchObject({ name: 'hero', width: 32, height: 16 });
    expect((decoded.pixels as HTMLCanvasElement).getContext).toBeTypeOf('function');
    expect(deps.drawImage).toHaveBeenCalledTimes(1);
    expect(deps.revokeObjectURL).toHaveBeenCalledWith('blob:fake');
  });

  it('enforces the size cap on the fallback path', async () => {
    const deps = fakeDeps(new FakeImage(9000, 10));
    await expect(decodeOnMainThread(source('big'), 8192, deps)).rejects.toThrow(DecodeError);
  });

  it('reports zero-size sources without touching the DOM', async () => {
    const zero: SpriteSource = { ...source('empty'), data: new Uint8Array(0), size: 0 };
    const deps = fakeDeps(new FakeImage(1, 1));
    await expect(decodeOnMainThread(zero, 8192, deps)).rejects.toThrow(DecodeError);
    expect(deps.createObjectURL).not.toHaveBeenCalled();
  });

  it('decodeBatch yields per-file isolation on the main-thread path', async () => {
    const deps = fakeDeps(new FakeImage(4, 4));
    const zero: SpriteSource = { ...source('empty'), data: new Uint8Array(0), size: 0 };
    const result = await decodeBatch([source('a'), zero, source('b')], {
      strategy: 'main-thread',
      mainThreadDeps: deps,
    });
    expect(result.decoded.map((d) => d.name)).toEqual(['a', 'b']);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0].code).toBe('zero-size');
  });
});

describe('per-file SVG routing inside a worker batch (review D1 / SPEC §4)', () => {
  function svgSource(name: string): SpriteSource {
    return { ...source(name), fileName: `${name}.svg`, mimeType: 'image/svg+xml' };
  }

  it('isSvgSource matches the SVG MIME type or a .svg file name', () => {
    expect(isSvgSource('image/svg+xml', 'a.png')).toBe(true);
    expect(isSvgSource('', 'a.svg')).toBe(true);
    expect(isSvgSource('', 'A.SVG')).toBe(true);
    expect(isSvgSource('image/png', 'a.png')).toBe(false);
    expect(isSvgSource('image/avif', 'a.avif')).toBe(false);
  });

  it('routes SVG sources to main-thread rasterisation; the worker only sees rasters', async () => {
    const worker = new FakeWorker(/* autoRespond */ true);
    const deps = fakeDeps(new FakeImage(20, 20));

    const result = await decodeBatch([source('ok'), svgSource('badge')], {
      strategy: 'worker',
      workerFactory: () => worker as unknown as Worker,
      mainThreadDeps: deps,
    });

    // The worker was only ever asked for the raster format…
    expect(worker.sent.map((sent) => sent.request.name)).toEqual(['ok']);
    // …while the SVG went through Image + canvas at its intrinsic size.
    expect(result.decoded.map((d) => d.name)).toEqual(['ok', 'badge']);
    expect(result.decoded[1]).toMatchObject({ width: 20, height: 20 });
    expect(result.errors).toHaveLength(0);
    expect(deps.drawImage).toHaveBeenCalledTimes(1);
    expect(deps.revokeObjectURL).toHaveBeenCalledTimes(1);
  });

  it('does not spawn a decode worker for an all-SVG batch', async () => {
    const deps = fakeDeps(new FakeImage(4, 4));
    const result = await decodeBatch([svgSource('only')], {
      strategy: 'worker',
      workerFactory: () => {
        throw new Error('worker must not be spawned for an all-SVG batch');
      },
      mainThreadDeps: deps,
    });
    expect(result.decoded.map((d) => d.name)).toEqual(['only']);
    expect(result.errors).toHaveLength(0);
  });

  it('isolates a malformed SVG to its own error in a worker batch', async () => {
    const worker = new FakeWorker(/* autoRespond */ true);
    const deps = fakeDeps(new FakeImage(4, 4, /* failLoad */ true));

    const result = await decodeBatch([source('ok'), svgSource('bad')], {
      strategy: 'worker',
      workerFactory: () => worker as unknown as Worker,
      mainThreadDeps: deps,
    });

    expect(worker.sent.map((sent) => sent.request.name)).toEqual(['ok']);
    expect(result.decoded.map((d) => d.name)).toEqual(['ok']);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]).toMatchObject({ code: 'decode-failed', fileName: 'bad.svg' });
  });

  it('applies the per-file size cap to rasterised SVG dimensions', async () => {
    const worker = new FakeWorker();
    const deps = fakeDeps(new FakeImage(9000, 10));

    const result = await decodeBatch([svgSource('huge')], {
      strategy: 'worker',
      workerFactory: () => worker as unknown as Worker,
      mainThreadDeps: deps,
    });

    expect(worker.sent).toHaveLength(0);
    expect(result.decoded).toHaveLength(0);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]).toMatchObject({ code: 'size-cap-exceeded', fileName: 'huge.svg' });
  });
});