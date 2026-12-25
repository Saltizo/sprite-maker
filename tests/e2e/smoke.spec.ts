/**
 * WP5 smoke e2e (SPEC §3 GUI + §2 J1/J5/J6): import fixture files through
 * the file input, verify the list/error badges, wait for the worker pack,
 * assert the preview canvas is non-empty, exercise Export ZIP + project
 * save, and verify settings persistence across reload.
 *
 * Only Chromium is provisioned for this repo; other browser projects are
 * skipped (same gating as the WP1/WP4 specs).
 */

import { expect, test, type Page } from '@playwright/test';
import { join } from 'node:path';

test.skip(({ browserName }) => browserName !== 'chromium');

const FIXTURES = join(import.meta.dirname, '../../public/fixtures');

/** Poll until the pack finishes (worker round-trip + decode takes a moment). */
async function waitForPacked(page: Page) {
  await expect(page.locator('.statusbar .status-phase')).toHaveText(/Packed via/, {
    timeout: 30_000,
  });
}

/** Read whether the preview canvas has any non-transparent pixels. */
function canvasHasPixels(page: Page) {
  return page.locator('canvas.preview-canvas').evaluate((element) => {
    const canvas = element as HTMLCanvasElement;
    const ctx = canvas.getContext('2d');
    if (!ctx || canvas.width === 0 || canvas.height === 0) return false;
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    for (let i = 3; i < data.length; i += 4) {
      if (data[i] !== 0) return true;
    }
    return false;
  });
}

test('import → pack → preview → export smoke', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'sprite-maker' })).toBeVisible();

  // Import 4 PNGs + 1 non-image (J6: the bad file must not abort the batch).
  await page.getByTestId('import-images').setInputFiles([
    join(FIXTURES, 'red-square.png'),
    join(FIXTURES, 'green-square.png'),
    join(FIXTURES, 'blue-tall.png'),
    join(FIXTURES, 'yellow-dot.png'),
    join(FIXTURES, 'notes.txt'),
  ]);

  // All five files surface in the list: four sprites + one error row.
  await expect(page.getByRole('listitem')).toHaveCount(5, { timeout: 20_000 });
  const errorRow = page.locator('.sprite-row.has-error');
  await expect(errorRow).toHaveCount(1);
  await expect(errorRow).toContainText('notes.txt');
  await expect(errorRow.locator('.status-badge')).toHaveText('error');

  // Live pack runs automatically after import (debounced).
  await waitForPacked(page);
  await expect(page.locator('.statusbar .status-message')).toContainText(
    'Packed 4 sprites into 1 bin',
  );

  // Per-sprite trim statuses appear after packing (SPEC §3 badges).
  await expect(page.locator('.status-badge.status-trimmed').first()).toBeVisible();

  // Preview canvas renders the atlas (non-empty pixels).
  await expect
    .poll(() => canvasHasPixels(page), { timeout: 15_000, message: 'canvas stays empty' })
    .toBe(true);

  // Stats readout: atlas name, dimensions, occupancy, memory.
  await expect(page.locator('.preview-stats')).toContainText('atlas-1.png');
  await expect(page.locator('.preview-stats')).toContainText('occupancy');
  await expect(page.locator('.preview-stats')).toContainText('4 sprites');

  // Export ZIP (J1): atlas images + JSON + README download.
  const [zipDownload] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Export ZIP' }).click(),
  ]);
  expect(zipDownload.suggestedFilename()).toBe('sprite-maker-atlas.zip');

  // Project JSON save (SPEC §6.4): names + settings, no pixels.
  const [projectDownload] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Save project' }).click(),
  ]);
  expect(projectDownload.suggestedFilename()).toBe('sprite-maker-project.json');
});

test('settings changes re-pack live and persist across reload (J5)', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('import-images').setInputFiles([
    join(FIXTURES, 'red-square.png'),
    join(FIXTURES, 'green-square.png'),
  ]);
  await waitForPacked(page);

  const statsBefore = (await page.locator('.preview-stats').textContent())?.trim();
  expect(statsBefore).toBeTruthy();

  // Turning trim off changes sprite extents → different atlas geometry.
  await page.getByLabel('Trim transparent borders').uncheck();
  await expect
    .poll(
      async () => (await page.locator('.preview-stats').textContent())?.trim(),
      { timeout: 20_000, message: 'stats did not change after trim toggle' },
    )
    .not.toBe(statsBefore);

  // Preset buttons set max side; the setting autosaves (localStorage, J5).
  await page.getByRole('button', { name: '1024' }).click();
  await expect(page.getByLabel('Max width')).toHaveValue('1024');

  await page.reload();
  await expect(page.getByLabel('Max width')).toHaveValue('1024');
  await expect(page.getByLabel('Trim transparent borders')).not.toBeChecked();
});

test('whole-window drag & drop is wired (J2 fast path)', async ({ page }) => {
  await page.goto('/');
  // Simulate a drop with a DataTransfer carrying one fixture file (served
  // from public/fixtures). The app's window-level drop handler feeds it
  // through the ingest pipeline.
  await page.evaluate(async (url) => {
    const response = await fetch(url);
    const blob = await response.blob();
    const file = new File([blob], 'dropped-red.png', { type: 'image/png' });
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(file);
    window.dispatchEvent(new DragEvent('drop', { dataTransfer, bubbles: true, cancelable: true }));
  }, `/fixtures/red-square.png`);

  await expect(page.getByRole('listitem')).toHaveCount(1, { timeout: 20_000 });
  await waitForPacked(page);
  await expect(page.locator('.statusbar .status-message')).toContainText('Packed 1 sprite');
});