/**
 * Pack service: bridges app state to the WP4 pack core (SPEC §5–§7.6).
 *
 * The pack core (and maxrects-packer behind it) is dynamically imported so
 * it stays out of the initial bundle. Two transport details matter here:
 *
 * 1. The pack worker `close()`s the bitmaps it receives, so we hand it
 *    *fresh* `createImageBitmap` copies per run — the retained originals
 *    must survive for live re-packs when settings change (SPEC §2-J2).
 * 2. Progress: the WP7 pack protocol carries id-correlated `pack-progress`
 *    messages (worker path) and the fallback pipeline exposes an
 *    `onProgress` hook — both funnel into the `onProgress` callback below,
 *    which the provider maps to reducer state for the determinate bar.
 */

import type { PackAtlasOutput, PackProgressUpdate } from '../../core/pack-client';
import type { AppSettings, SpriteEntry } from '../state/types';

/** The included, decoded entries eligible for packing. */
export function packableEntries(entries: readonly SpriteEntry[]): SpriteEntry[] {
  return entries.filter((entry) => entry.included && entry.decoded !== undefined);
}

/**
 * Pack the given entries with the current settings. Throws when nothing is
 * packable or the pipeline fails; callers surface errors via the status bar.
 *
 * WP7: `onProgress` receives incremental phase/percent updates while the
 * pack runs (worker progress messages or the fallback pipeline hook), so
 * the preview can show a determinate progress bar.
 */
export async function packEntries(
  entries: readonly SpriteEntry[],
  settings: AppSettings,
  onProgress?: (update: PackProgressUpdate) => void,
): Promise<PackAtlasOutput> {
  const packable = packableEntries(entries);
  if (packable.length === 0) {
    throw new Error('No included sprites with decoded pixels to pack');
  }

  const { packAtlases } = await import('../../core/pack-client');

  // Fresh independent bitmaps per run (see module comment).
  const sources = await Promise.all(
    packable.map(async (entry) => {
      const decoded = entry.decoded;
      if (!decoded) throw new Error(`Sprite "${entry.name}" lost its decoded pixels`);
      return {
        name: decoded.name,
        fileName: decoded.fileName,
        width: decoded.width,
        height: decoded.height,
        pixels: await createImageBitmap(decoded.pixels as CanvasImageSource),
      };
    }),
  );

  return packAtlases(sources, {
    pack: {
      mode: settings.layoutMode,
      maxWidth: settings.maxWidth,
      maxHeight: settings.maxHeight,
      padding: settings.padding,
      extrude: settings.extrude,
      allowRotation: settings.allowRotation,
      scale: settings.scale,
      nearestNeighbour: settings.nearestNeighbour,
      multiBin: settings.multiBin,
    },
    trim: settings.trim,
    keepOriginalSize: settings.keepOriginalSize,
    jsonFormats: settings.jsonFormats,
    imageFormat: settings.imageFormat,
    webpQuality: settings.webpQuality,
    onProgress,
  });
}
