/**
 * WP5 core support: the `trim` on/off pipeline option (SPEC §5.3).
 *
 * The WP3/WP4 pipeline trimmed unconditionally; WP5's settings panel needs
 * an explicit trim on/off control, so `runPackPipeline` (and the worker /
 * pack-client plumbing) now accept `trim?: boolean` (default true). These
 * tests pin the off-variant semantics: full-extent placement, full-size
 * metadata, `trimmed: false`.
 */

import { describe, expect, it } from 'vitest';
import { runPackPipeline, type PipelineSpriteInput } from '../../src/core/render/pipeline';
import type { RgbaImage } from '../../src/core/trim';
import { createFakeRenderDeps } from './fake-canvas';

/** Solid-color sprite with an optional fully transparent 1px border. */
function makePixels(width: number, height: number, transparentBorder: boolean): RgbaImage {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const idx = (y * width + x) * 4;
      const border =
        transparentBorder && (x === 0 || y === 0 || x === width - 1 || y === height - 1);
      data[idx] = 200;
      data[idx + 1] = 40;
      data[idx + 2] = 40;
      data[idx + 3] = border ? 0 : 255;
    }
  }
  return { data, width, height };
}

const BORDERED: PipelineSpriteInput = {
  name: 'bordered',
  fileName: 'bordered.png',
  pixels: makePixels(8, 6, true),
};

const PACK_BASE = { mode: 'maxrects', maxWidth: 64, maxHeight: 64 } as const;

describe('pipeline trim option (SPEC §5.3)', () => {
  it('defaults to trimming: bordered sprites report trimmed rects', async () => {
    const deps = createFakeRenderDeps();
    const result = await runPackPipeline([BORDERED], { pack: PACK_BASE }, deps);

    expect(result.sprites).toHaveLength(1);
    const [sprite] = result.sprites;
    expect(sprite.trim.trimmed).toBe(true);
    // 1px transparent border removed: 8×6 source → 6×4 content.
    expect(sprite.trim.rect).toEqual({ x: 1, y: 1, w: 6, h: 4 });
    expect(result.pack.bins[0]?.placements[0]).toMatchObject({ width: 6, height: 4 });
  });

  it('trim=false keeps full source dimensions and reports trimmed:false', async () => {
    const deps = createFakeRenderDeps();
    const result = await runPackPipeline(
      [BORDERED],
      { pack: PACK_BASE, trim: false },
      deps,
    );

    const [sprite] = result.sprites;
    expect(sprite.trim.trimmed).toBe(false);
    expect(sprite.trim.rect).toEqual({ x: 0, y: 0, w: 8, h: 6 });
    expect(sprite.trim.sourceWidth).toBe(8);
    expect(sprite.trim.sourceHeight).toBe(6);
    expect(result.pack.bins[0]?.placements[0]).toMatchObject({ width: 8, height: 6 });
  });

  it('trim=false output is deterministic for identical inputs', async () => {
    const run = async () => {
      const deps = createFakeRenderDeps();
      const result = await runPackPipeline(
        [BORDERED],
        { pack: PACK_BASE, trim: false },
        deps,
      );
      return result.atlases.map((atlas) => ({
        imageName: atlas.imageName,
        bin: { width: atlas.bin.width, height: atlas.bin.height },
        hashJson: atlas.hashJson,
      }));
    };

    expect(await run()).toEqual(await run());
  });

  it('JSON metadata reflects trim=false via full frames and trimmed:false', async () => {
    const deps = createFakeRenderDeps();
    const result = await runPackPipeline(
      [BORDERED],
      { pack: PACK_BASE, trim: false, jsonFormats: ['hash'] },
      deps,
    );

    const hashJson = result.atlases[0]?.hashJson;
    expect(hashJson).toBeDefined();
    const parsed = JSON.parse(hashJson ?? '{}') as {
      frames: Record<string, { frame: { w: number; h: number }; trimmed: boolean }>;
    };
    expect(parsed.frames['bordered']).toMatchObject({
      frame: { w: 8, h: 6 },
      trimmed: false,
    });
  });
});
