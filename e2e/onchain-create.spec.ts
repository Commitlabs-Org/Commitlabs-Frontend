import { expect, test } from '@playwright/test';
import { expectWriteOrdering, installSorobanMocks } from './fixtures/soroban';

test('creates and funds a commitment on-chain', async ({ page }) => {
  const calls = await installSorobanMocks(page);
  await page.goto('/create');
  await page.getByRole('button', { name: 'Connect wallet' }).click();
  await expect(page.getByRole('button', { name: /GBRP\.\.\./ })).toBeVisible();

  await page.getByRole('radio', { name: /Balanced/i }).click();
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('button', { name: 'Review' }).click();
  await page.getByRole('checkbox').check();
  await page.getByRole('button', { name: 'Create commitment' }).click();

  await expect(page.getByRole('heading', { name: 'Commitment created' })).toBeVisible();
  await expect(page.getByText('42 · 1,000 USDC for 30 days')).toBeVisible();
  await expectWriteOrdering(calls, 'create_commitment');
  await expectWriteOrdering(calls, 'fund_escrow');
});
