import { expect, test } from '@playwright/test';

// Placeholder spec (WP1 scaffold). Runnable once Playwright browsers are
// installed (`npx playwright install`); real import→pack→export flows land
// with later work packages.
test('app shell renders', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'sprite-maker' })).toBeVisible();
});