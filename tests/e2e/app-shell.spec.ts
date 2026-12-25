import { expect, test } from '@playwright/test';

// Placeholder spec (WP1 scaffold). Real import→pack→export flows land with
// later work packages. Only Chromium is provisioned for this repo
// (`npx playwright install chromium`); re-enable the other browser projects
// once their browsers are installed.
test.skip(({ browserName }) => browserName !== 'chromium');

test('app shell renders', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'sprite-maker' })).toBeVisible();
});