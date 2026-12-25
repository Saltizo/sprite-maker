/**
 * WP6 export e2e (SPEC §2 J1/J3/J6, §6): engine presets drive the JSON
 * format default + the README wiring snippet; ZIP-contents options drop
 * files from the bundle; the empty state is a self-explaining drop zone and
 * the memory-pressure banner is dismissable + re-arming. The downloaded
 * ZIP is verified in-test with JSZip (names, PNG signature, JSON schemas,
 * README markers).
 *
 * Only Chromium is provisioned for this repo; other browser projects are
 * skipped (same gating as the other e2e specs).
 */

import { expect, test, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import JSZip from 'jszip';

test.skip(({ browserName }) => browserName !== 'chromium');

const FIXTURES = join(import.meta.dirname, '../../public/fixtures');
const SPRITE_FILES = ['red-square.png', 'green-square.png', 'blue-tall.png', 'yellow-dot.png'];

/** Poll until the pack finishes (worker round-trip + decode takes a moment). */
async function waitForPacked(page: Page) {
  await expect(page.locator('.statusbar .status-phase')).toHaveText(/Packed via/, {
    timeout: 30_000,
  });
}

/**
 * Apply a settings mutation and wait for the debounced re-pack to finish.
 *
 * A naive "wait for Packed via" is racy: the status bar still reads "Packed
 * via …" from the *previous* pack until the ~300 ms debounce fires, so the
 * export would download stale output. Instead we install a MutationObserver
 * on the phase element *before* mutating and only resolve once the phase has
 * passed through 'Packing…' and landed back on 'Packed via' — a full, fresh
 * pack cycle keyed to this very change.
 */
async function changeAndAwaitRepack(page: Page, mutate: () => unknown) {
  await page.evaluate(() => {
    const w = window as unknown as {
      __repackSeen?: { sawPacking: boolean; done: boolean };
    };
    w.__repackSeen = { sawPacking: false, done: false };
    const el = document.querySelector('.status-phase');
    if (!el) throw new Error('status-phase element missing');
    let last = el.textContent ?? '';
    new MutationObserver(() => {
      const text = el.textContent ?? '';
      if (last.startsWith('Packing')) w.__repackSeen!.sawPacking = true;
      if (w.__repackSeen!.sawPacking && text.startsWith('Packed via')) {
        w.__repackSeen!.done = true;
      }
      last = text;
    }).observe(el, { childList: true, characterData: true, subtree: true });
  });
  await mutate();
  await page.waitForFunction(
    () =>
      (window as unknown as { __repackSeen?: { done: boolean } }).__repackSeen?.done === true,
    undefined,
    { timeout: 30_000 },
  );
}

/** Import the four PNG fixtures through the file input. */
async function importSprites(page: Page) {
  await page.getByTestId('import-images').setInputFiles(
    SPRITE_FILES.map((file) => join(FIXTURES, file)),
  );
}

/** Click Export ZIP and return the parsed bundle. */
async function exportZip(page: Page): Promise<JSZip> {
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Export ZIP' }).click(),
  ]);
  expect(download.suggestedFilename()).toBe('sprite-maker-atlas.zip');
  const path = await download.path();
  expect(path).toBeTruthy();
  return JSZip.loadAsync(await readFile(path!));
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47];

/** Read a required ZIP entry as bytes (fails loudly when missing). */
async function readEntry(zip: JSZip, name: string): Promise<Uint8Array> {
  const file = zip.file(name);
  expect(file, `ZIP is missing "${name}"`).not.toBeNull();
  return file!.async('uint8array');
}

test('empty state is a self-explaining drop zone (J6)', async ({ page }) => {
  await page.goto('/');
  const empty = page.getByTestId('empty-state');
  await expect(empty).toBeVisible();
  await expect(empty).toContainText('No sprites yet');
  await expect(empty).toContainText(/Drop images, a folder, or a ZIP/);
  await expect(empty).toContainText(/packs locally/);
  // Nothing imported yet → no memory-pressure banner either.
  await expect(page.locator('.memory-banner')).toHaveCount(0);
});

test('Phaser 3 preset (default): hash JSON + engine README (J1/J3)', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('combobox', { name: 'Engine preset' })).toHaveValue('phaser3');

  await importSprites(page);
  await waitForPacked(page);

  const zip = await exportZip(page);
  const names = Object.keys(zip.files).sort();
  expect(names).toEqual(['README.md', 'atlas-1.json', 'atlas-1.png']);

  // The atlas image is a real PNG.
  const png = await readEntry(zip, 'atlas-1.png');
  expect(Array.from(png.slice(0, PNG_SIGNATURE.length))).toEqual(PNG_SIGNATURE);

  // The hash JSON follows the SPEC §6.2 schema and points at the image.
  const hash = JSON.parse(await zip.file('atlas-1.json')!.async('string'));
  expect(hash.frames).toBeTruthy();
  expect(Object.keys(hash.frames)).toHaveLength(4);
  expect(hash.meta.image).toBe('atlas-1.png');
  expect(hash.meta.format).toBe('RGBA8888');

  // The README leads with the Phaser 3 wiring snippet.
  const readme = await zip.file('README.md')!.async('string');
  expect(readme).toContain('## Engine wiring — Phaser 3');
  expect(readme).toContain("this.load.atlas('atlas', 'atlas-1.png', 'atlas-1.json')");
});

test('PixiJS preset: Assets.load snippet (J3)', async ({ page }) => {
  await page.goto('/');
  await importSprites(page);
  await waitForPacked(page);

  await changeAndAwaitRepack(page, () =>
    page.getByRole('combobox', { name: 'Engine preset' }).selectOption('pixijs'),
  );

  const zip = await exportZip(page);
  const readme = await zip.file('README.md')!.async('string');
  expect(readme).toContain('## Engine wiring — PixiJS');
  expect(readme).toContain('Assets.load(');
  expect(readme).toContain('pixi.js');
  // Hash schema stays the default for PixiJS.
  expect(Object.keys(zip.files).sort()).toEqual(['README.md', 'atlas-1.json', 'atlas-1.png']);
});

test('TexturePacker preset switches JSON to Array; manual override sticks (J3)', async ({
  page,
}) => {
  await page.goto('/');
  await importSprites(page);
  await waitForPacked(page);

  // The preset sets the JSON format *default*…
  await changeAndAwaitRepack(page, () =>
    page.getByRole('combobox', { name: 'Engine preset' }).selectOption('texturepacker-array'),
  );
  await expect(page.getByLabel('Hash')).not.toBeChecked();
  await expect(page.getByLabel('Array')).toBeChecked();

  let zip = await exportZip(page);
  expect(Object.keys(zip.files).sort()).toEqual([
    'README.md',
    'atlas-1-array.json',
    'atlas-1.png',
  ]);
  const array = JSON.parse(await zip.file('atlas-1-array.json')!.async('string'));
  expect(Array.isArray(array)).toBe(true);
  expect(array).toHaveLength(4);
  expect(array[0].filename).toBeTruthy();
  expect(array[0].frame).toBeTruthy();
  const readme = await zip.file('README.md')!.async('string');
  expect(readme).toContain('## Engine wiring — TexturePacker JSON Array');

  // …but a manual override afterwards sticks (preset is a default, not a lock).
  await changeAndAwaitRepack(page, () => page.getByLabel('Hash').check());
  zip = await exportZip(page);
  expect(Object.keys(zip.files).sort()).toEqual([
    'README.md',
    'atlas-1-array.json',
    'atlas-1.json',
    'atlas-1.png',
  ]);
});

test('ZIP-contents options drop README and images from the bundle (§6.4)', async ({ page }) => {
  await page.goto('/');
  await importSprites(page);
  await waitForPacked(page);

  // README.md off.
  await page.getByLabel('README.md').uncheck();
  let zip = await exportZip(page);
  expect(Object.keys(zip.files)).not.toContain('README.md');
  expect(zip.file('atlas-1.png')).not.toBeNull();

  // Atlas images off too — JSON metadata stays.
  await page.getByLabel('Atlas image(s)').uncheck();
  zip = await exportZip(page);
  expect(Object.keys(zip.files).sort()).toEqual(['atlas-1.json']);
});

test('WebP output option renames the atlas image (§6.1)', async ({ page }) => {
  await page.goto('/');
  await importSprites(page);
  await waitForPacked(page);

  await changeAndAwaitRepack(page, () =>
    page.getByLabel('Image format').selectOption('webp'),
  );

  const zip = await exportZip(page);
  expect(Object.keys(zip.files).sort()).toEqual(['README.md', 'atlas-1.json', 'atlas-1.webp']);
});

test('memory-pressure banner appears near capacity, is dismissable, and re-arms (J6)', async ({
  page,
}) => {
  await page.goto('/');
  await importSprites(page);
  await expect(page.locator('.memory-banner')).toHaveCount(0);

  // Push utilisation over the 90 % threshold: the four fixtures total
  // 3 392 px; at scale 4 that is 54 272 px vs a 240×240 bin (57 600 px)
  // ≈ 94 %, single-bin.
  await page.getByLabel('Max width').fill('240');
  await page.getByLabel('Max height').fill('240');
  await page.getByLabel('Scale').fill('4');
  await page.getByLabel('Multi-bin').uncheck();

  const banner = page.locator('.memory-banner');
  await expect(banner).toBeVisible({ timeout: 10_000 });
  await expect(banner).toContainText('240×240');
  await expect(banner).toContainText(/approaching the limit|does not fit one bin/);

  // Dismissable.
  await page.getByRole('button', { name: 'Dismiss memory warning' }).click();
  await expect(banner).toHaveCount(0);

  // A settings change is a new pressure context: shrink to 200×200
  // (54 272 / 40 000 ≈ 136 % → over capacity) and the banner re-arms.
  await page.getByLabel('Max width').fill('200');
  await page.getByLabel('Max height').fill('200');
  await expect(banner).toBeVisible({ timeout: 10_000 });
  await expect(banner).toContainText('does not fit one bin');
});
