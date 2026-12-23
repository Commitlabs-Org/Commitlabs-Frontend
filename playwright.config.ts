import { defineConfig, devices } from '@playwright/test';

const onchainSelected =
  process.argv.includes('--project=chromium-onchain') ||
  (process.argv.includes('--project') &&
    process.argv[process.argv.indexOf('--project') + 1] === 'chromium-onchain');
const PORT = Number(process.env.PORT ?? (onchainSelected ? 3001 : 3000));
const BASE_URL = `http://localhost:${PORT}`;
const ONCHAIN_CONTRACT_ID = 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM';

export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  workers: process.env.CI ? 2 : undefined,
  reporter: [['list'], ['html', { open: 'never' }]],
  use: {
    baseURL: BASE_URL,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    {
      name: 'chromium',
      testIgnore: ['**/onchain-*.spec.ts'],
      use: { ...devices['Desktop Chrome'] },
    },
    {
      name: 'chromium-onchain',
      testMatch: '**/onchain-*.spec.ts',
      testIgnore: onchainSelected ? undefined : ['**/onchain-*.spec.ts'],
      use: { ...devices['Desktop Chrome'] },
    },
  ],
  webServer: {
    command: 'npm run build && npm run start',
    url: BASE_URL,
    reuseExistingServer: !process.env.CI,
    timeout: 180_000,
    env: {
      ...process.env,
      PORT: String(PORT),
      NEXT_PUBLIC_ESCROW_CONTRACT_ID: onchainSelected ? ONCHAIN_CONTRACT_ID : '',
    },
  },
});
