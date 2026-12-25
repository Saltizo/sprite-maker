import { expect, test } from '@playwright/test';

/**
 * WP4 render/export E2E (SPEC §6/§7.6/§8.3): runs the real pack pipeline in
 * headless Chromium — OffscreenCanvas worker compositing, browser-native PNG
 * encoding (convertToBlob), and the chunked main-thread fallback (toBlob).
 *
 * The specs import source modules straight from the Vite dev server (:5199),
 * which also serves the module worker (`src/workers/pack-worker.ts`) used by
 * `defaultPackWorkerFactory`. The app shell on :4173 is exercised by
 * `app-shell.spec.ts`.
 *
 * Chromium-only: OffscreenCanvas-in-worker support is the feature gate under
 * test, and only Chromium is provisioned for this repo.
 */
test.skip(({ browserName }) => browserName !== 'chromium');

test.use({ baseURL: 'http://localhost:5199' });

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

interface AtlasReport {
  imageName: string;
  width: number;
  height: number;
  mime: string;
  byteLength: number;
  signature: number[];
  redPixels: number;
  bluePixels: number;
  pixelHash: string;
  hashJson: string;
  arrayJson: string;
}

interface WorkerPackReport {
  strategy: string;
  atlasCount: number;
  atlases: AtlasReport[];
  determinism: {
    sameAtlasCount: boolean;
    sameBytes: boolean;
    sameHashJson: boolean;
    sameArrayJson: boolean;
  };
}

test('pack worker reports ready with OffscreenCanvas support', async ({ page }) => {
  await page.goto('/');
  const ready = await page.evaluate(async () => {
    const url = '/src/core/pack-client.ts';
    const mod = await import(url);
    const worker: Worker = mod.defaultPackWorkerFactory();
    try {
      return await new Promise<{ offscreenCanvas: boolean }>((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error('pack worker ping timed out')),
          15_000,
        );
        worker.onmessage = (event: MessageEvent) => {
          const msg = event.data as { kind?: string; offscreenCanvas?: boolean };
          if (msg?.kind === 'pack-ready') {
            clearTimeout(timer);
            resolve({ offscreenCanvas: msg.offscreenCanvas === true });
          }
        };
        worker.onerror = (event: ErrorEvent) => {
          clearTimeout(timer);
          reject(new Error(`pack worker error: ${event.message}`));
        };
        worker.postMessage({ kind: 'ping' });
      });
    } finally {
      worker.terminate();
    }
  });
  expect(ready).toEqual({ offscreenCanvas: true });
});

test('worker path composites, encodes real PNGs and is deterministic', async ({ page }) => {
  await page.goto('/');
  const report = await page.evaluate(async (): Promise<WorkerPackReport> => {
    const url = '/src/core/pack-client.ts';
    const mod = await import(url);

    const makeSprite = async (
      name: string,
      width: number,
      height: number,
      cssColor: string,
    ) => {
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('no 2d context');
      ctx.fillStyle = cssColor;
      ctx.fillRect(0, 0, width, height);
      const bitmap = await createImageBitmap(canvas);
      return { name, fileName: `${name}.png`, width, height, pixels: bitmap };
    };

    const sprites = [
      await makeSprite('red', 8, 8, '#ff0000'),
      await makeSprite('blue', 4, 4, '#0000ff'),
    ];

    const pack = {
      mode: 'grid',
      maxWidth: 32,
      maxHeight: 32,
      padding: 2,
      extrude: 0,
      scale: 1,
      nearestNeighbour: true,
      allowRotation: false,
      multiBin: false,
    };
    const options = {
      pack,
      strategy: 'worker',
      jsonFormats: ['hash', 'array'],
      imageFormat: 'png',
    };

    const fnv1a = (bytes: Uint8ClampedArray): string => {
      let h = 0x811c9dc5;
      for (let i = 0; i < bytes.length; i += 1) {
        h ^= bytes[i];
        h = Math.imul(h, 0x01000193) >>> 0;
      }
      return h.toString(16).padStart(8, '0');
    };

    const describe = async (atlas: {
      imageName: string;
      image: Blob;
      hashJson?: string;
      arrayJson?: string;
    }) => {
      const bytes = new Uint8Array(await atlas.image.arrayBuffer());
      // Decodability: a real PNG parse + pixel readback in the browser.
      const bitmap = await createImageBitmap(atlas.image);
      const width = bitmap.width;
      const height = bitmap.height;
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('no 2d context');
      ctx.drawImage(bitmap, 0, 0);
      const px = ctx.getImageData(0, 0, width, height).data;
      bitmap.close();
      let red = 0;
      let blue = 0;
      for (let i = 0; i < px.length; i += 4) {
        if (px[i] === 255 && px[i + 1] === 0 && px[i + 2] === 0 && px[i + 3] === 255) red += 1;
        if (px[i] === 0 && px[i + 1] === 0 && px[i + 2] === 255 && px[i + 3] === 255) blue += 1;
      }
      return {
        imageName: atlas.imageName,
        width,
        height,
        mime: atlas.image.type,
        byteLength: bytes.length,
        signature: Array.from(bytes.slice(0, 8)),
        redPixels: red,
        bluePixels: blue,
        pixelHash: fnv1a(px),
        hashJson: atlas.hashJson ?? '',
        arrayJson: atlas.arrayJson ?? '',
      };
    };

    const first = await mod.packAtlases(sprites, options);
    // Determinism (SPEC §5.6): identical inputs + settings ⇒ identical bytes.
    const second = await mod.packAtlases(sprites, options);

    const atlases: AtlasReport[] = [];
    for (const atlas of first.atlases) atlases.push(await describe(atlas));

    const sameAtlasCount = first.atlases.length === second.atlases.length;
    let sameBytes = true;
    let sameHashJson = true;
    let sameArrayJson = true;
    const shared = Math.min(first.atlases.length, second.atlases.length);
    for (let i = 0; i < shared; i += 1) {
      const a = new Uint8Array(await first.atlases[i].image.arrayBuffer());
      const b = new Uint8Array(await second.atlases[i].image.arrayBuffer());
      if (a.length !== b.length) sameBytes = false;
      else {
        for (let j = 0; j < a.length; j += 1) {
          if (a[j] !== b[j]) {
            sameBytes = false;
            break;
          }
        }
      }
      if ((first.atlases[i].hashJson ?? '') !== (second.atlases[i].hashJson ?? '')) {
        sameHashJson = false;
      }
      if ((first.atlases[i].arrayJson ?? '') !== (second.atlases[i].arrayJson ?? '')) {
        sameArrayJson = false;
      }
    }

    return {
      strategy: first.strategy,
      atlasCount: first.atlases.length,
      atlases,
      determinism: { sameAtlasCount, sameBytes, sameHashJson, sameArrayJson },
    };
  });

  expect(report.strategy).toBe('worker');
  expect(report.atlasCount).toBe(1);

  const [atlas] = report.atlases;
  expect(atlas.imageName).toBe('atlas-1.png');
  expect(atlas.mime).toBe('image/png');
  expect(atlas.signature).toEqual(PNG_SIGNATURE);
  expect(atlas.byteLength).toBeGreaterThan(64);
  expect(atlas.width).toBeGreaterThan(0);
  expect(atlas.height).toBeGreaterThan(0);
  // Content check: the solid sprites survived compositing with exact colors.
  expect(atlas.redPixels).toBe(64); // 8×8 solid red
  expect(atlas.bluePixels).toBe(16); // 4×4 solid blue

  // JSON metadata accompanies the image and points at the right files.
  const hash = JSON.parse(atlas.hashJson) as {
    meta: { image: string };
    frames: Record<string, unknown>;
  };
  expect(hash.meta.image).toBe('atlas-1.png');
  expect(Object.keys(hash.frames).sort()).toEqual(['blue', 'red']);
  const array = JSON.parse(atlas.arrayJson) as Array<{ filename: string }>;
  expect(array.map((entry) => entry.filename).sort()).toEqual(['blue.png', 'red.png']);

  expect(report.determinism).toEqual({
    sameAtlasCount: true,
    sameBytes: true,
    sameHashJson: true,
    sameArrayJson: true,
  });
});

test('main-thread fallback composites and encodes real PNGs', async ({ page }) => {
  await page.goto('/');
  const report = await page.evaluate(async () => {
    const url = '/src/core/pack-client.ts';
    const mod = await import(url);

    const canvas = document.createElement('canvas');
    canvas.width = 6;
    canvas.height = 6;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('no 2d context');
    ctx.fillStyle = '#00ff00';
    ctx.fillRect(0, 0, 6, 6);
    const bitmap = await createImageBitmap(canvas);

    const output = await mod.packAtlases(
      [{ name: 'green', fileName: 'green.png', width: 6, height: 6, pixels: bitmap }],
      {
        pack: {
          mode: 'grid',
          maxWidth: 16,
          maxHeight: 16,
          padding: 2,
          extrude: 0,
          scale: 1,
          nearestNeighbour: true,
          allowRotation: false,
          multiBin: false,
        },
        strategy: 'main-thread',
        jsonFormats: ['hash'],
        imageFormat: 'png',
      },
    );

    const atlas = output.atlases[0];
    const bytes = new Uint8Array(await atlas.image.arrayBuffer());
    const decoded = await createImageBitmap(atlas.image);
    const width = decoded.width;
    const height = decoded.height;
    const readback = document.createElement('canvas');
    readback.width = width;
    readback.height = height;
    const rctx = readback.getContext('2d');
    if (!rctx) throw new Error('no 2d context');
    rctx.drawImage(decoded, 0, 0);
    const px = rctx.getImageData(0, 0, width, height).data;
    decoded.close();
    let green = 0;
    for (let i = 0; i < px.length; i += 4) {
      if (px[i] === 0 && px[i + 1] === 255 && px[i + 2] === 0 && px[i + 3] === 255) green += 1;
    }
    return {
      strategy: output.strategy as string,
      imageName: atlas.imageName as string,
      mime: atlas.image.type as string,
      signature: Array.from(bytes.slice(0, 8)),
      greenPixels: green,
      hashJsonName: (atlas.hashJsonName ?? '') as string,
    };
  });

  expect(report.strategy).toBe('main-thread');
  expect(report.imageName).toBe('atlas-1.png');
  expect(report.mime).toBe('image/png');
  expect(report.signature).toEqual(PNG_SIGNATURE);
  expect(report.greenPixels).toBe(36); // 6×6 solid green
  expect(report.hashJsonName).toBe('atlas-1.json');
});