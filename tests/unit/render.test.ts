/**
 * WP4 render/export unit tests (SPEC §5–§6).
 *
 * Canvas work runs against the software-canvas test double
 * (`tests/unit/fake-canvas.ts`) so everything — extrude, compositing
 * order, rotation, the full pipeline, JSON metadata — is verified without
 * a browser. Real PNG encoding is verified in the headless-Chromium e2e
 * spec (`tests/e2e/render.spec.ts`).
 *
 * Golden fixtures live in `tests/unit/render-golden/`.
 * Regenerate with `UPDATE_GOLDEN=1 npx vitest run tests/unit/render.test.ts`.
 */

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { extrudeRgba } from '../../src/core/render/extrude';
import { renderAtlas } from '../../src/core/render/composite';
import { detectOffscreenCanvas, domRenderDeps, offscreenRenderDeps } from '../../src/core/render/deps';
import { frameYield, packOnMainThread } from '../../src/core/render/main-thread';
import {
  imageExtension,
  runPackPipeline,
  type PipelineSpriteInput,
} from '../../src/core/render/pipeline';
import type { PackBin, PackOptions, PackPlacement, PackResult } from '../../src/core/pack';
import type { TrimInfo } from '../../src/core/trim';
import type { RgbaImage } from '../../src/core/trim';
import {
  PackAtlasError,
  WorkerPackClient,
  detectPackEnvironment,
  packAtlases,
  selectPackStrategy,
  type PackAtlasOutput,
} from '../../src/core/pack-client';
import type { DecodedImage } from '../../src/core/decode-client';
import type {
  PackAtlasRequest,
  PackAtlasSuccess,
  PackWorkerMessage,
} from '../../src/workers/pack-protocol';
import {
  createFakeRenderDeps,
  FakeCanvas,
  pixelAt,
  readFakePixels,
} from './fake-canvas';
import type { PipelineAtlasResult } from '../../src/core/render/pipeline';
import type { RenderCanvas, RenderedAtlas } from '../../src/core/render/types';

const UPDATE_GOLDEN = process.env.UPDATE_GOLDEN === '1';
const GOLDEN_DIR = join(dirname(fileURLToPath(import.meta.url)), 'render-golden');

/* ------------------------------------------------------------------ */
/* Sprite recipes                                                      */
/* ------------------------------------------------------------------ */

type Rgb = [number, number, number, number];

const RED: Rgb = [255, 0, 0, 255];
const GREEN: Rgb = [0, 255, 0, 255];
const BLUE: Rgb = [0, 0, 255, 255];
const YELLOW: Rgb = [255, 255, 0, 255];

/** Deterministic sprite pixels: solid fill, or a transparent 1px border. */
function makePixels(
  width: number,
  height: number,
  color: Rgb,
  recipe: 'solid' | 'bordered' | 'center-dot',
): RgbaImage {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const idx = (y * width + x) * 4;
      let c = color;
      if (recipe === 'bordered' && (x === 0 || y === 0 || x === width - 1 || y === height - 1)) {
        c = [0, 0, 0, 0];
      }
      if (recipe === 'center-dot' && !(x === Math.floor(width / 2) && y === Math.floor(height / 2))) {
        c = color;
      }
      data[idx] = c[0];
      data[idx + 1] = c[1];
      data[idx + 2] = c[2];
      data[idx + 3] = c[3];
    }
  }
  if (recipe === 'center-dot') {
    // Invert: everything is the color except the centre, which is green.
    const idx = (Math.floor(height / 2) * width + Math.floor(width / 2)) * 4;
    data[idx] = GREEN[0];
    data[idx + 1] = GREEN[1];
    data[idx + 2] = GREEN[2];
    data[idx + 3] = GREEN[3];
  }
  return { data, width, height };
}

interface GoldenSprite {
  name: string;
  fileName: string;
  width: number;
  height: number;
  color: Rgb;
  recipe: 'solid' | 'bordered' | 'center-dot';
}

function buildInputs(sprites: readonly GoldenSprite[]): PipelineSpriteInput[] {
  return sprites.map((sprite) => ({
    name: sprite.name,
    fileName: sprite.fileName,
    pixels: makePixels(sprite.width, sprite.height, sprite.color, sprite.recipe),
  }));
}

/* ------------------------------------------------------------------ */
/* Synthetic bins for renderAtlas                                      */
/* ------------------------------------------------------------------ */

function placement(over: Partial<PackPlacement> & Pick<PackPlacement, 'name'>): PackPlacement {
  return {
    x: 0,
    y: 0,
    width: over.sourceWidth ?? 1,
    height: over.sourceHeight ?? 1,
    rotated: false,
    sourceWidth: 1,
    sourceHeight: 1,
    extrude: 0,
    ...over,
  };
}

function bin(placements: PackPlacement[], width: number, height: number): PackBin {
  return { index: 0, width, height, placements };
}

/** The seam returns `RenderCanvas`; unit tests know it is a FakeCanvas. */
function asFake(canvas: RenderCanvas): FakeCanvas {
  return canvas as unknown as FakeCanvas;
}

function atlasCtx(rendered: RenderedAtlas) {
  const ctx = asFake(rendered.canvas).getContext('2d');
  if (!ctx) throw new Error('no fake ctx');
  return ctx;
}

/* ------------------------------------------------------------------ */
/* extrudeRgba — pure ring duplication                                 */
/* ------------------------------------------------------------------ */

describe('extrudeRgba (SPEC §5.5, pure RGBA function)', () => {
  it('duplicates the outermost ring into a (w+2e)×(h+2e) buffer', () => {
    // 2×2 checker: R G / B Y
    const src = new Uint8ClampedArray([
      255, 0, 0, 255, 0, 255, 0, 255,
      0, 0, 255, 255, 255, 255, 0, 255,
    ]);
    const out = extrudeRgba(src, 2, 2, 1);
    expect(out.length).toBe(4 * 4 * 4);

    // The 4×4 output: ring of edge colours, original block in the middle.
    const at = (x: number, y: number): number[] => {
      const i = (y * 4 + x) * 4;
      return [out[i], out[i + 1], out[i + 2], out[i + 3]];
    };
    // Top row = duplicate of source row 0 (R G), left column = duplicate of col 0.
    expect(at(0, 0)).toEqual([255, 0, 0, 255]); // corner: nearest = top-left
    expect(at(1, 0)).toEqual([255, 0, 0, 255]);
    expect(at(2, 0)).toEqual([0, 255, 0, 255]);
    expect(at(3, 0)).toEqual([0, 255, 0, 255]); // right edge duplicates col 1
    expect(at(0, 1)).toEqual([255, 0, 0, 255]);
    expect(at(1, 1)).toEqual([255, 0, 0, 255]); // original (0,0)
    expect(at(2, 1)).toEqual([0, 255, 0, 255]); // original (1,0)
    expect(at(3, 1)).toEqual([0, 255, 0, 255]);
    expect(at(0, 2)).toEqual([0, 0, 255, 255]); // bottom edge duplicates row 1
    expect(at(1, 2)).toEqual([0, 0, 255, 255]); // original (0,1)
    expect(at(2, 2)).toEqual([255, 255, 0, 255]); // original (1,1)
    expect(at(3, 2)).toEqual([255, 255, 0, 255]);
    expect(at(0, 3)).toEqual([0, 0, 255, 255]); // bottom edge duplicates row 1
    expect(at(3, 3)).toEqual([255, 255, 0, 255]); // bottom-right corner
  });

  it('amount 0 returns an equal copy (new reference)', () => {
    const src = new Uint8ClampedArray([1, 2, 3, 4]);
    const out = extrudeRgba(src, 1, 1, 0);
    expect(out).not.toBe(src);
    expect(Array.from(out)).toEqual([1, 2, 3, 4]);
  });

  it('clamps amount to 0–4 and floors fractions; non-finite → 0', () => {
    const tiny = new Uint8ClampedArray(4); // a 1×1 sprite
    // amount 4 on a 1×1 sprite → 9×9; amount 0 (clamped from −3/NaN) → 1×1.
    expect(extrudeRgba(tiny, 1, 1, 5).length).toBe((1 + 8) * (1 + 8) * 4);
    expect(extrudeRgba(tiny, 1, 1, -3).length).toBe(4);
    expect(extrudeRgba(tiny, 1, 1, Number.NaN).length).toBe(4);
    expect(extrudeRgba(tiny, 1, 1, 2.9).length).toBe((1 + 4) * (1 + 4) * 4);
  });

  it('is deterministic for identical input', () => {
    const src = makePixels(5, 4, RED, 'bordered');
    const a = extrudeRgba(src.data, src.width, src.height, 3);
    const b = extrudeRgba(src.data, src.width, src.height, 3);
    expect(Array.from(a)).toEqual(Array.from(b));
  });
});

/* ------------------------------------------------------------------ */
/* renderAtlas — compositing order, rotation, bleed                    */
/* ------------------------------------------------------------------ */

describe('renderAtlas (SPEC §5.4–§5.6)', () => {
  it('draws every extrude ring before any sprite pixel (deterministic bleed)', () => {
    const sprites = [
      makePixels(2, 2, RED, 'solid'),
      makePixels(2, 2, BLUE, 'solid'),
    ];
    const binA = bin(
      [
        placement({ name: 'a', x: 0, y: 0, sourceWidth: 2, sourceHeight: 2, extrude: 1, sourceIndex: 0 }),
        placement({ name: 'b', x: 4, y: 0, sourceWidth: 2, sourceHeight: 2, extrude: 1, sourceIndex: 1 }),
      ],
      8,
      4,
    );
    const deps = createFakeRenderDeps();
    const [rendered] = renderAtlas([binA], sprites, deps);
    const ops = atlasCtx(rendered).ops.filter((op) => op.op === 'drawImage');

    // 4 draws total: 2 rings (4×4 source+ring) then 2 sprites (2×2).
    expect(ops.length).toBe(4);
    expect(ops.slice(0, 2).every((op) => op.sw === 4 && op.sh === 4)).toBe(true);
    expect(ops.slice(2, 4).every((op) => op.sw === 2 && op.sh === 2)).toBe(true);
  });

  it('rotates 90° CW: the left source pixel lands on top', () => {
    // 2×1 sprite: red left, green right. Rotated placement: footprint 1×2.
    const src = new Uint8ClampedArray([...RED, ...GREEN]);
    const binR = bin(
      [placement({ name: 'r', x: 3, y: 2, width: 1, height: 2, sourceWidth: 2, sourceHeight: 1, rotated: true, sourceIndex: 0 })],
      4,
      4,
    );
    const deps = createFakeRenderDeps();
    const [rendered] = renderAtlas([binR], [{ data: src, width: 2, height: 1 }], deps);
    const pixels = readFakePixels(asFake(rendered.canvas));
    expect(pixelAt(pixels, 3, 2)).toEqual(RED); // top of the rotated footprint
    expect(pixelAt(pixels, 3, 3)).toEqual(GREEN); // bottom
    expect(pixelAt(pixels, 0, 0)).toEqual([0, 0, 0, 0]);
  });

  it('duplicates the edge ring into the padding gap', () => {
    // 1×1 red sprite at (2,2), extrude 2 → 5×5 red block at (0,0).
    const sprites = [makePixels(1, 1, RED, 'solid')];
    const binE = bin(
      [placement({ name: 'e', x: 2, y: 2, sourceWidth: 1, sourceHeight: 1, extrude: 2, sourceIndex: 0 })],
      5,
      5,
    );
    const deps = createFakeRenderDeps();
    const [rendered] = renderAtlas([binE], sprites, deps);
    const pixels = readFakePixels(asFake(rendered.canvas));
    expect(pixelAt(pixels, 0, 0)).toEqual(RED);
    expect(pixelAt(pixels, 4, 4)).toEqual(RED);
    expect(pixelAt(pixels, 2, 2)).toEqual(RED);
  });

  it('overlapping bleed regions resolve to the later placement; sprites cover rings', () => {
    // A red 2×2 at (0,0), B blue 2×2 at (3,0), extrude 2 each.
    // Ring A spans x 0..3, ring B spans x 1..6 → overlap x 1..3 = B (later).
    // Row 4 is outside both rings → transparent.
    const sprites = [makePixels(2, 2, RED, 'solid'), makePixels(2, 2, BLUE, 'solid')];
    const binO = bin(
      [
        placement({ name: 'a', x: 0, y: 0, sourceWidth: 2, sourceHeight: 2, extrude: 2, sourceIndex: 0 }),
        placement({ name: 'b', x: 3, y: 0, sourceWidth: 2, sourceHeight: 2, extrude: 2, sourceIndex: 1 }),
      ],
      8,
      5,
    );
    const deps = createFakeRenderDeps();
    const [rendered] = renderAtlas([binO], sprites, deps);
    const pixels = readFakePixels(asFake(rendered.canvas));
    expect(pixelAt(pixels, 0, 0)).toEqual(RED); // A sprite over A ring
    expect(pixelAt(pixels, 1, 0)).toEqual(RED); // A sprite covers B's ring
    expect(pixelAt(pixels, 2, 0)).toEqual(BLUE); // overlap: later ring wins
    expect(pixelAt(pixels, 3, 0)).toEqual(BLUE); // B sprite
    expect(pixelAt(pixels, 0, 4)).toEqual([0, 0, 0, 0]); // untouched gap row
  });

  it('missing sprite pixels draw nothing (total, no throw)', () => {
    const binN = bin([placement({ name: 'n', x: 0, y: 0, sourceWidth: 2, sourceHeight: 2, sourceIndex: 7 })], 4, 4);
    const deps = createFakeRenderDeps();
    const [rendered] = renderAtlas([binN], [], deps);
    const pixels = readFakePixels(asFake(rendered.canvas));
    expect(pixelAt(pixels, 0, 0)).toEqual([0, 0, 0, 0]);
  });
});

/* ------------------------------------------------------------------ */
/* Pipeline + golden fixtures                                          */
/* ------------------------------------------------------------------ */

interface GoldenAtlas {
  number: number;
  width: number;
  height: number;
  imageName: string;
  pixelsB64: string;
  hashJsonName: string;
  hashJson: string;
  arrayJsonName?: string;
  arrayJson?: string;
  placements: PackPlacement[];
}

interface GoldenFixture {
  id: string;
  sprites: GoldenSprite[];
  pack: PackOptions;
  jsonFormats: string[];
  atlases: GoldenAtlas[];
  spriteTrims: { name: string; trim: TrimInfo }[];
}

async function runPipeline(
  sprites: readonly GoldenSprite[],
  pack: PackOptions,
  jsonFormats: readonly ('hash' | 'array')[] = ['hash', 'array'],
) {
  const deps = createFakeRenderDeps();
  const result = await runPackPipeline(buildInputs(sprites), { pack, jsonFormats }, deps);
  return { deps, result };
}

function goldenAtlasOf(atlas: PipelineAtlasResult): GoldenAtlas {
  const pixels = readFakePixels(asFake(atlas.canvas));
  return {
    number: atlas.number,
    width: atlas.width,
    height: atlas.height,
    imageName: atlas.imageName,
    pixelsB64: Buffer.from(pixels.data).toString('base64'),
    hashJsonName: atlas.hashJsonName,
    hashJson: atlas.hashJson ?? '',
    arrayJsonName: atlas.arrayJsonName,
    arrayJson: atlas.arrayJson,
    placements: atlas.bin.placements,
  };
}

function goldenCase(
  id: string,
  sprites: readonly GoldenSprite[],
  pack: PackOptions,
  extra?: (result: Awaited<ReturnType<typeof runPackPipeline>>) => void,
) {
  const path = join(GOLDEN_DIR, `${id}.json`);
  return async () => {
    const { result } = await runPipeline(sprites, pack);
    const atlases = result.atlases.map(goldenAtlasOf);

    if (UPDATE_GOLDEN) {
      mkdirSync(GOLDEN_DIR, { recursive: true });
      const fixture: GoldenFixture = {
        id,
        sprites: [...sprites],
        pack,
        jsonFormats: ['hash', 'array'],
        atlases,
        spriteTrims: result.sprites.map((s) => ({ name: s.name, trim: s.trim })),
      };
      writeFileSync(path, `${JSON.stringify(fixture, null, 2)}\n`, 'utf8');
      extra?.(result);
      return;
    }

    const fixture = JSON.parse(readFileSync(path, 'utf8')) as GoldenFixture;
    expect(fixture.id).toBe(id);
    expect(fixture.sprites).toEqual(sprites as GoldenSprite[]);
    expect(fixture.pack).toEqual(pack);
    expect(result.atlases.length).toBe(fixture.atlases.length);
    for (let i = 0; i < fixture.atlases.length; i += 1) {
      const expected = fixture.atlases[i];
      const actual = atlases[i];
      expect(actual.number).toBe(expected.number);
      expect(actual.width).toBe(expected.width);
      expect(actual.height).toBe(expected.height);
      expect(actual.imageName).toBe(expected.imageName);
      expect(actual.pixelsB64).toBe(expected.pixelsB64);
      expect(actual.hashJson).toBe(expected.hashJson);
      expect(actual.arrayJson).toBe(expected.arrayJson);
      expect(actual.placements).toEqual(expected.placements);
    }
    expect(result.sprites.map((s) => ({ name: s.name, trim: s.trim }))).toEqual(fixture.spriteTrims);
    extra?.(result);
  };
}

const goldenSprites: GoldenSprite[] = [
  { name: 'tall', fileName: 'tall.png', width: 6, height: 16, color: RED, recipe: 'solid' },
  { name: 'wide', fileName: 'wide.png', width: 16, height: 6, color: GREEN, recipe: 'bordered' },
  { name: 'block', fileName: 'block.png', width: 8, height: 8, color: BLUE, recipe: 'center-dot' },
  { name: 'dot', fileName: 'dot.png', width: 4, height: 4, color: YELLOW, recipe: 'solid' },
];

describe('golden fixtures: pipeline determinism + JSON schemas (SPEC §5.6/§6.2)', () => {
  it('single-bin maxrects with rotation + extrude', goldenCase(
    'single',
    goldenSprites,
    {
      mode: 'maxrects',
      maxWidth: 64,
      maxHeight: 64,
      padding: 1,
      extrude: 1,
      scale: 1,
      nearestNeighbour: true,
      allowRotation: true,
      multiBin: false,
    },
    (result) => {
      // The fixture must exercise rotation and extrude to be meaningful.
      const placements = result.pack.bins.flatMap((b) => b.placements);
      expect(result.pack.bins.length).toBe(1);
      expect(placements.some((p) => p.rotated)).toBe(true);
      expect(placements.every((p) => p.extrude === 1)).toBe(true);
    },
  ));

  it('multi-bin emits one self-contained JSON per atlas with matching meta.image', goldenCase(
    'multibin',
    goldenSprites,
    {
      mode: 'maxrects',
      maxWidth: 16,
      maxHeight: 16,
      padding: 2,
      extrude: 2,
      scale: 1,
      nearestNeighbour: true,
      allowRotation: true,
      multiBin: true,
    },
    (result) => {
      expect(result.atlases.length).toBeGreaterThanOrEqual(2);
      for (const atlas of result.atlases) {
        const hash = JSON.parse(atlas.hashJson ?? '{}') as { meta: { image: string } };
        expect(hash.meta.image).toBe(atlas.imageName);
        expect(atlas.imageName).toBe(`atlas-${atlas.number}.png`);
        const array = JSON.parse(atlas.arrayJson ?? '[]') as Array<{ filename: string }>;
        expect(array.length).toBeGreaterThan(0);
        expect(array.every((entry) => entry.filename.endsWith('.png'))).toBe(true);
      }
    },
  ));

  it('grid with overlapping extrude rings (padding < extrude)', goldenCase(
    'extrude-overlap',
    [
      { name: 'left', fileName: 'left.png', width: 4, height: 4, color: RED, recipe: 'solid' },
      { name: 'right', fileName: 'right.png', width: 4, height: 4, color: BLUE, recipe: 'solid' },
    ],
    {
      mode: 'grid',
      maxWidth: 32,
      maxHeight: 32,
      padding: 1,
      extrude: 2,
      scale: 1,
      nearestNeighbour: true,
      allowRotation: false,
      multiBin: false,
    },
  ));

  it('same inputs + settings produce identical bytes and JSON (two runs)', async () => {
    const pack: PackOptions = {
      mode: 'maxrects',
      maxWidth: 48,
      maxHeight: 48,
      padding: 2,
      extrude: 2,
      scale: 1,
      nearestNeighbour: true,
      allowRotation: true,
      multiBin: false,
    };
    const first = await runPipeline(goldenSprites, pack);
    const second = await runPipeline(goldenSprites, pack);
    expect(first.result.atlases.length).toBe(second.result.atlases.length);
    for (let i = 0; i < first.result.atlases.length; i += 1) {
      const a = goldenAtlasOf(first.result.atlases[i]);
      const b = goldenAtlasOf(second.result.atlases[i]);
      expect(a.pixelsB64).toBe(b.pixelsB64);
      expect(a.hashJson).toBe(b.hashJson);
      expect(a.arrayJson).toBe(b.arrayJson);
      expect(a.imageName).toBe(b.imageName);
    }
    // Encoded blobs are deterministic too (SPMK header + pixels).
    const bytesA = await first.result.atlases[0].image.arrayBuffer();
    const bytesB = await second.result.atlases[0].image.arrayBuffer();
    expect(Buffer.from(bytesA).equals(Buffer.from(bytesB))).toBe(true);
  });
});

/* ------------------------------------------------------------------ */
/* Main-thread fallback chunking                                       */
/* ------------------------------------------------------------------ */

describe('main-thread fallback (SPEC §7.6)', () => {
  it('frameYield uses requestAnimationFrame when available', async () => {
    let rafCalls = 0;
    const fakeGlobal = {
      requestAnimationFrame: (cb: () => void) => {
        rafCalls += 1;
        queueMicrotask(cb);
        return rafCalls;
      },
    };
    await frameYield(fakeGlobal)();
    expect(rafCalls).toBe(1);
  });

  it('frameYield falls back to setTimeout without rAF', async () => {
    await frameYield({})(); // resolves; no throw is the assertion
  });

  it('packOnMainThread yields between sprites and bins', async () => {
    let yields = 0;
    const deps = createFakeRenderDeps();
    const result = await packOnMainThread(buildInputs(goldenSprites), {
      pack: {
        mode: 'grid',
        maxWidth: 32,
        maxHeight: 32,
        padding: 1,
        extrude: 0,
        scale: 1,
        nearestNeighbour: true,
        allowRotation: false,
        multiBin: true,
      },
      deps,
      yieldStep: async () => {
        yields += 1;
      },
    });
    // One yield per sprite + one per encoded atlas.
    expect(yields).toBe(goldenSprites.length + result.atlases.length);
    expect(result.atlases.length).toBeGreaterThanOrEqual(1);
  });
});

/* ------------------------------------------------------------------ */
/* Pack client: detection, worker protocol, fallback                   */
/* ------------------------------------------------------------------ */

class FakePackWorker {
  onmessage: ((event: MessageEvent<PackWorkerMessage>) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  sent: PackAtlasRequest[] = [];
  terminated = false;
  /** When set, every posted request gets this response (async). */
  responder: ((req: PackAtlasRequest) => PackWorkerMessage | Error) | null = null;

  postMessage(msg: PackAtlasRequest): void {
    this.sent.push(msg);
    if (!this.responder) return;
    const outcome = this.responder(msg);
    queueMicrotask(() => {
      if (outcome instanceof Error) {
        this.onerror?.(new ErrorEvent('error', { message: outcome.message }));
      } else {
        this.onmessage?.(new MessageEvent('message', { data: outcome }));
      }
    });
  }

  terminate(): void {
    this.terminated = true;
  }
}

function minimalPackResult(bins: PackBin[] = []): PackResult {
  return {
    mode: 'grid',
    bins,
    unplaced: [],
    warnings: [],
    padding: 2,
    extrude: 0,
    scale: 1,
    nearestNeighbour: true,
    allowRotation: false,
  };
}

function cannedSuccess(id: number): PackAtlasSuccess {
  return {
    kind: 'pack-result',
    id,
    ok: true,
    pack: minimalPackResult(),
    sprites: [],
    atlases: [
      {
        number: 1,
        width: 2,
        height: 2,
        imageName: 'atlas-1.png',
        image: new Uint8Array([1, 2, 3, 4]).buffer,
        imageMime: 'image/png',
        hashJsonName: 'atlas-1.json',
        hashJson: '{"frames":{}}',
      },
    ],
  };
}

function fakeDecodedImages(): DecodedImage[] {
  const toCanvas = (): CanvasImageSource => {
    const canvas = new FakeCanvas(4, 4);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('no fake ctx');
    const pixels = makePixels(4, 4, RED, 'solid');
    ctx.putImageData(
      { data: pixels.data as Uint8ClampedArray, width: 4, height: 4 },
      0,
      0,
    );
    return canvas as unknown as CanvasImageSource;
  };
  return [
    { name: 'a', fileName: 'a.png', width: 4, height: 4, pixels: toCanvas() },
    { name: 'b', fileName: 'b.png', width: 4, height: 4, pixels: toCanvas() },
  ];
}

describe('pack client (SPEC §7.6/§8.3)', () => {
  it('detects worker + OffscreenCanvas capabilities', () => {
    expect(
      detectPackEnvironment({ Worker: class {}, OffscreenCanvas: class {} }),
    ).toEqual({ workerSupported: true, offscreenCanvasSupported: true });
    expect(detectPackEnvironment({})).toEqual({
      workerSupported: false,
      offscreenCanvasSupported: false,
    });
  });

  it('selects worker only when both worker and OffscreenCanvas exist', () => {
    expect(selectPackStrategy({ workerSupported: true, offscreenCanvasSupported: true })).toBe('worker');
    expect(selectPackStrategy({ workerSupported: true, offscreenCanvasSupported: false })).toBe('main-thread');
    expect(selectPackStrategy({ workerSupported: false, offscreenCanvasSupported: true })).toBe('main-thread');
    expect(selectPackStrategy({ workerSupported: false, offscreenCanvasSupported: false })).toBe('main-thread');
  });

  it('OffscreenCanvas detection is feature-based (deps helpers exist)', () => {
    expect(detectOffscreenCanvas({ OffscreenCanvas: class {} })).toBe(true);
    expect(detectOffscreenCanvas({})).toBe(false);
    expect(typeof offscreenRenderDeps().createCanvas).toBe('function');
    expect(typeof domRenderDeps().createCanvas).toBe('function');
  });

  it('WorkerPackClient correlates responses by id, out of order', async () => {
    const worker = new FakePackWorker();
    const client = new WorkerPackClient(() => worker as unknown as Worker);

    const first = client.pack({ sprites: [], pack: { mode: 'grid', maxWidth: 8, maxHeight: 8 } });
    const second = client.pack({ sprites: [], pack: { mode: 'grid', maxWidth: 8, maxHeight: 8 } });

    expect(worker.sent.map((m) => m.id)).toEqual([1, 2]);
    // Answer the second request first.
    worker.onmessage?.(new MessageEvent('message', { data: cannedSuccess(2) }));
    worker.onmessage?.(new MessageEvent('message', { data: cannedSuccess(1) }));

    const [r2, r1] = await Promise.all([second, first]);
    expect(r1.id).toBe(1);
    expect(r2.id).toBe(2);
    client.close();
  });

  it('WorkerPackClient surfaces ok:false as PackAtlasError', async () => {
    const worker = new FakePackWorker();
    const client = new WorkerPackClient(() => worker as unknown as Worker);
    const pending = client.pack({ sprites: [], pack: { mode: 'grid', maxWidth: 8, maxHeight: 8 } });
    worker.onmessage?.(
      new MessageEvent('message', {
        data: {
          kind: 'pack-result',
          id: 1,
          ok: false,
          error: { code: 'render-failed', message: 'boom' },
        },
      }),
    );
    await expect(pending).rejects.toThrow(PackAtlasError);
    await expect(pending).rejects.toMatchObject({ code: 'render-failed' });
    client.close();
  });

  it('worker onerror rejects all pending requests; close terminates', async () => {
    const worker = new FakePackWorker();
    const client = new WorkerPackClient(() => worker as unknown as Worker);
    const pending = client.pack({ sprites: [], pack: { mode: 'grid', maxWidth: 8, maxHeight: 8 } });
    worker.onerror?.(new ErrorEvent('error', { message: 'crashed' }));
    await expect(pending).rejects.toThrow(/crashed/);
    expect(worker.terminated).toBe(false);
    client.close();
    expect(worker.terminated).toBe(true);
  });

  it('packAtlases maps a successful worker response (transferred bytes → Blob)', async () => {
    const worker = new FakePackWorker();
    worker.responder = (req) => cannedSuccess(req.id);
    const output: PackAtlasOutput = await packAtlases(fakeDecodedImages(), {
      pack: { mode: 'grid', maxWidth: 16, maxHeight: 16 },
      strategy: 'worker',
      workerFactory: () => worker as unknown as Worker,
    });
    expect(output.strategy).toBe('worker');
    expect(output.atlases.length).toBe(1);
    expect(output.atlases[0].imageName).toBe('atlas-1.png');
    expect(output.atlases[0].image).toBeInstanceOf(Blob);
    expect(output.atlases[0].image.type).toBe('image/png');
    const imageBytes = Buffer.from(await output.atlases[0].image.arrayBuffer());
    expect(imageBytes).toEqual(Buffer.from([1, 2, 3, 4]));
    expect(output.atlases[0].hashJson).toBe('{"frames":{}}');
    expect(worker.terminated).toBe(true); // client closed after the run
  });

  it('packAtlases falls back to the main thread on offscreen-unsupported', async () => {
    const worker = new FakePackWorker();
    worker.responder = (req) => ({
      kind: 'pack-result',
      id: req.id,
      ok: false,
      error: { code: 'offscreen-unsupported', message: 'old Safari' },
    });
    const output = await packAtlases(fakeDecodedImages(), {
      pack: { mode: 'grid', maxWidth: 16, maxHeight: 16, padding: 0 },
      strategy: 'worker',
      workerFactory: () => worker as unknown as Worker,
      mainThreadDeps: createFakeRenderDeps(),
      yieldStep: async () => {},
    });
    expect(output.strategy).toBe('main-thread');
    expect(output.atlases.length).toBe(1);
    expect(output.atlases[0].image.type).toBe('image/png');
  });

  it('packAtlases falls back when the worker transport itself fails', async () => {
    const worker = new FakePackWorker();
    worker.responder = () => new Error('DataCloneError');
    const output = await packAtlases(fakeDecodedImages(), {
      pack: { mode: 'grid', maxWidth: 16, maxHeight: 16, padding: 0 },
      strategy: 'worker',
      workerFactory: () => worker as unknown as Worker,
      mainThreadDeps: createFakeRenderDeps(),
      yieldStep: async () => {},
    });
    expect(output.strategy).toBe('main-thread');
  });

  it('packAtlases main-thread path produces PNG-named atlases + JSON', async () => {
    const output = await packAtlases(fakeDecodedImages(), {
      pack: { mode: 'grid', maxWidth: 16, maxHeight: 16, padding: 0 },
      strategy: 'main-thread',
      mainThreadDeps: createFakeRenderDeps(),
      yieldStep: async () => {},
      jsonFormats: ['hash'],
      imageFormat: 'png',
    });
    expect(output.strategy).toBe('main-thread');
    expect(output.atlases[0].imageName).toBe(`atlas-1.${imageExtension('png')}`);
    expect(output.atlases[0].hashJson).toBeDefined();
    expect(output.atlases[0].arrayJson).toBeUndefined();
    expect(output.sprites.length).toBe(2);
  });
});
