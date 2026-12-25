/**
 * v1 conformance e2e (docs/REVIEW-v1.md D1–D4): the SVG decode path runs
 * end-to-end in Chromium (worker batch + per-file main-thread routing),
 * malformed files stay isolated, the select-all/none control flips every
 * row, and the status bar carries the determinism note.
 *
 * Only Chromium is provisioned for this repo; other browser projects are
 * skipped (same gating as the smoke/fallback specs).
 */

import { expect, test, type Page } from '@playwright/test';
import { join } from 'node:path';

test.skip(({ browserName }) => browserName !== 'chromium');

const FIXTURES = join(import.meta.dirname, '../../public/fixtures');
const SVG_FIXTURES = join(import.meta.dirname, '../fixtures/svg');

/** Poll until the pack finishes (worker round-trip + decode takes a moment). */
async function waitForPacked(page: Page) {
  await expect(page.locator('.statusbar .status-phase')).toHaveText(/Packed via/, {
    timeout: 30_000,
  });
}

test('SVG imports end-to-end alongside a raster (review D1 / AC1)', async ({ page }) => {
  await page.goto('/');

  // The picker must advertise SVG (SPEC §4: SVG is a v1 accepted format).
  const accept = await page.getByTestId('import-images').getAttribute('accept');
  expect(accept).toContain('image/svg+xml');

  // Import one SVG + one PNG through the DEFAULT pipeline — no strategy
  // override — so the SVG main-thread routing inside the worker batch is
  // what makes this pass (Chromium createImageBitmap rejects SVG).
  await page.getByTestId('import-images').setInputFiles([
    join(SVG_FIXTURES, 'valid.svg'),
    join(FIXTURES, 'red-square.png'),
  ]);

  // Both files surface as rows; neither carries an error badge.
  await expect(page.getByRole('listitem')).toHaveCount(2, { timeout: 20_000 });
  await expect(page.locator('.sprite-row.has-error')).toHaveCount(0);
  const svgRow = page.locator('.sprite-row', { hasText: 'valid' });
  await expect(svgRow.locator('.status-badge')).toHaveText('ok');

  // Live pack includes the SVG: 2 sprites packed, no decode complaints.
  await waitForPacked(page);
  await expect(page.locator('.statusbar .status-message')).toContainText('Packed 2 sprites');
});

test('malformed SVG stays isolated to its own row (SPEC §2-J6 / review D1)', async ({
  page,
}) => {
  await page.goto('/');
  await page.getByTestId('import-images').setInputFiles([
    join(SVG_FIXTURES, 'malformed.svg'),
    join(FIXTURES, 'green-square.png'),
  ]);

  await expect(page.getByRole('listitem')).toHaveCount(2, { timeout: 20_000 });
  const errorRow = page.locator('.sprite-row.has-error');
  await expect(errorRow).toHaveCount(1);
  await expect(errorRow).toContainText('malformed');
  await expect(errorRow.locator('.status-badge')).toHaveText('error');

  // The good file still decodes and packs on its own.
  await waitForPacked(page);
  await expect(page.locator('.statusbar .status-message')).toContainText('Packed 1 sprite');
});

test('select-all/none control flips every row (review D2 / AC2)', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('import-images').setInputFiles([
    join(FIXTURES, 'red-square.png'),
    join(FIXTURES, 'green-square.png'),
  ]);
  await waitForPacked(page);

  const toggle = page.getByTestId('toggle-select-all');
  const checkboxes = page.locator('.sprite-row input[type="checkbox"]');
  await expect(checkboxes).toHaveCount(2);
  await expect(checkboxes.first()).toBeChecked();

  // Initial state: everything included → the control offers "Select none".
  await expect(toggle).toHaveText('Select none');
  await expect(toggle).toHaveAttribute('aria-label', 'Deselect all sprites');

  // Keyboard-reachable and operable (native button + Enter key).
  await toggle.focus();
  await page.keyboard.press('Enter');
  await expect(checkboxes.first()).not.toBeChecked();
  await expect(checkboxes.nth(1)).not.toBeChecked();
  await expect(toggle).toHaveText('Select all');
  await expect(toggle).toHaveAttribute('aria-label', 'Select all sprites');

  // Toggling back re-includes every row.
  await page.keyboard.press('Enter');
  await expect(checkboxes.first()).toBeChecked();
  await expect(checkboxes.nth(1)).toBeChecked();
});

test('status bar carries the determinism note (review D3 / AC3)', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('.statusbar .status-note')).toHaveText('same inputs → same output');
});
