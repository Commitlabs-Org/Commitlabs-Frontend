import { expect, test } from '@playwright/test';
import { installSorobanMocks } from './fixtures/soroban';

test('renders on-chain commitment attestations on its detail page', async ({ page }) => {
  const calls = await installSorobanMocks(page);
  await page.goto('/commitments/42');

  await expect(page.getByRole('heading', { name: 'Commitment #42' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Compliance Attestations' })).toBeVisible();
  await expect(page.getByRole('table').getByText('96 / 100')).toBeVisible();
  await expect(page.getByText('1 total attestation')).toBeVisible();
  await expect(calls.some((call) => call.functionName === 'get_attestations')).toBe(true);
});
