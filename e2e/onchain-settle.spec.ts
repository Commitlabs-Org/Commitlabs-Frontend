import { expect, test } from '@playwright/test';
import { expectWriteOrdering, installSorobanMocks } from './fixtures/soroban';

test('settles a matured on-chain commitment from the dashboard', async ({ page }) => {
  const calls = await installSorobanMocks(page);
  await page.goto('/dashboard');
  await page.getByRole('button', { name: 'Connect wallet' }).click();

  const card = page.locator('article.commit').filter({ hasText: '1,000 USDC' });
  await expect(card).toBeVisible();
  await card.getByRole('button', { name: 'Settle' }).click();

  await expect(page.getByText(/Commitment #42 settled:/)).toBeVisible();
  await expectWriteOrdering(calls, 'settle_commitment');
});
