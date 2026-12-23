import { expect, test } from '@playwright/test';
import { installSorobanMocks } from './fixtures/soroban';

test('disables commitment submission while the escrow contract is paused', async ({ page }) => {
  const calls = await installSorobanMocks(page, { paused: true });
  await page.goto('/create');
  await page.getByRole('button', { name: 'Connect wallet' }).click();

  await page.getByRole('radio', { name: /Balanced/i }).click();
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('button', { name: 'Review' }).click();
  await page.getByRole('checkbox').check();

  await expect(page.getByText(/temporarily paused/i)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Create commitment' })).toBeDisabled();
  expect(calls.some((call) => call.method === 'sendTransaction')).toBe(false);
});
