import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { getAddress, getNetwork, requestAccess, signTransaction } from '@stellar/freighter-api';
import {
  connectFreighter,
  fetchXlmBalance,
  getWalletAddress,
  getWalletNetworkPassphrase,
  signWithWallet,
} from './wallet';
import { TxError } from './soroban/errors';

vi.mock('@stellar/freighter-api', () => ({
  requestAccess: vi.fn(),
  getAddress: vi.fn(),
  getNetwork: vi.fn(),
  signTransaction: vi.fn(),
}));

describe('wallet.ts - fetchXlmBalance', () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('maps 404 to unfunded status with friendbot link', async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 404,
      statusText: 'Not Found',
      json: async () => ({
        type: 'https://stellar.org/horizon-errors/not_found',
        title: 'Resource Missing',
        status: 404,
      }),
    });

    const testAddress = 'GAEXAMPLE1234567890';
    const res = await fetchXlmBalance(testAddress);

    expect(res.status).toBe('unfunded');
    if (res.status === 'unfunded') {
      expect(res.message).toBe('Account not funded on testnet');
      expect(res.friendbotUrl).toContain('friendbot');
      expect(res.friendbotUrl).toContain(encodeURIComponent(testAddress));
    }
  });

  it('maps network error to error status with retry capability', async () => {
    global.fetch = vi.fn().mockRejectedValue(new TypeError('Failed to connect to Horizon'));

    const res = await fetchXlmBalance('GAEXAMPLE1234567890');

    expect(res.status).toBe('error');
    if (res.status === 'error') {
      expect(res.kind).toBe('network');
      expect(res.canRetry).toBe(true);
      expect(res.message).toContain("Couldn't load balance");
    }
  });

  it('maps HTTP server error (500) to error status with retry capability', async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 500,
      statusText: 'Internal Server Error',
      json: async () => ({ error: 'Horizon server error' }),
    });

    const res = await fetchXlmBalance('GAEXAMPLE1234567890');

    expect(res.status).toBe('error');
    if (res.status === 'error') {
      expect(res.kind).toBe('http');
      expect(res.canRetry).toBe(true);
    }
  });

  it('returns native XLM balance on success', async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        balances: [
          { asset_type: 'credit_alphanum4', balance: '500.00' },
          { asset_type: 'native', balance: '1234.56789' },
        ],
      }),
    });

    const res = await fetchXlmBalance('GAEXAMPLE1234567890');

    expect(res.status).toBe('success');
    if (res.status === 'success') {
      expect(res.balance).toBe('1234.56789');
    }
  });

  it('aborts when external signal is aborted', async () => {
    const controller = new AbortController();
    controller.abort();

    const res = await fetchXlmBalance('GAEXAMPLE1234567890', {
      signal: controller.signal,
    });

    expect(res.status).toBe('error');
  });
});

describe('wallet.ts - Freighter adapter', () => {
  const TEST_PASSPHRASE = 'Test SDF Network ; September 2015';
  const ADDRESS = 'GABC1234XYZW5678';

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('getWalletAddress returns the address from Freighter getAddress', async () => {
    vi.mocked(getAddress).mockResolvedValue({ address: ADDRESS });

    await expect(getWalletAddress()).resolves.toBe(ADDRESS);
  });

  it('getWalletAddress converts a Freighter error object into a failed TxError with a hint', async () => {
    vi.mocked(getAddress).mockResolvedValue({
      address: '',
      error: { code: 5000, message: 'Freighter is not connected' },
    });

    await expect(getWalletAddress()).rejects.toMatchObject({
      name: 'TxError',
      kind: 'failed',
      hint: expect.any(String),
      details: 'Freighter is not connected',
    });
  });

  it('getWalletAddress maps a rejected error object to a rejected TxError with a hint', async () => {
    vi.mocked(getAddress).mockResolvedValue({
      address: '',
      error: { code: 4001, message: 'User declined access' },
    });

    try {
      await getWalletAddress();
      expect.fail('Expected getWalletAddress to reject');
    } catch (err) {
      expect(err).toBeInstanceOf(TxError);
      expect((err as TxError).kind).toBe('rejected');
      expect((err as TxError).hint).toBeTruthy();
    }
  });

  it('getWalletNetworkPassphrase returns the passphrase from Freighter getNetwork', async () => {
    vi.mocked(getNetwork).mockResolvedValue({ network: 'TESTNET', networkPassphrase: TEST_PASSPHRASE });

    await expect(getWalletNetworkPassphrase()).resolves.toBe(TEST_PASSPHRASE);
  });

  it('getWalletNetworkPassphrase converts a Freighter error object into a failed TxError with a hint', async () => {
    vi.mocked(getNetwork).mockResolvedValue({
      network: '',
      networkPassphrase: '',
      error: { code: 5000, message: 'Freighter extension not found' },
    });

    await expect(getWalletNetworkPassphrase()).rejects.toMatchObject({
      name: 'TxError',
      kind: 'failed',
      hint: expect.any(String),
    });
  });

  it('signWithWallet passes the network passphrase and returns signedTxXdr', async () => {
    vi.mocked(signTransaction).mockResolvedValue({
      signedTxXdr: 'SIGNED_XDR',
      signerAddress: ADDRESS,
    });

    await expect(signWithWallet('UNSIGNED_XDR', TEST_PASSPHRASE)).resolves.toBe('SIGNED_XDR');
    expect(signTransaction).toHaveBeenCalledWith('UNSIGNED_XDR', {
      networkPassphrase: TEST_PASSPHRASE,
    });
  });

  it('maps signTransaction error object to rejected TxError with a hint', async () => {
    vi.mocked(signTransaction).mockResolvedValue({
      signedTxXdr: '',
      signerAddress: '',
      error: { code: 4001, message: 'User declined access' },
    });

    try {
      await signWithWallet('UNSIGNED_XDR', TEST_PASSPHRASE);
      expect.fail('Expected signWithWallet to reject');
    } catch (err) {
      expect(err).toBeInstanceOf(TxError);
      expect((err as TxError).kind).toBe('rejected');
      expect((err as TxError).hint).toBeTruthy();
    }
  });

  it('maps a generic signTransaction error object to failed TxError with a hint', async () => {
    vi.mocked(signTransaction).mockResolvedValue({
      signedTxXdr: '',
      signerAddress: '',
      error: { code: 5000, message: 'Signing failed' },
    });

    await expect(signWithWallet('UNSIGNED_XDR', TEST_PASSPHRASE)).rejects.toMatchObject({
      name: 'TxError',
      kind: 'failed',
      hint: expect.any(String),
    });
  });

  it('connectFreighter requests access and records the wallet network passphrase', async () => {
    vi.mocked(requestAccess).mockResolvedValue({ address: ADDRESS });
    vi.mocked(getNetwork).mockResolvedValue({ network: 'TESTNET', networkPassphrase: TEST_PASSPHRASE });

    await expect(connectFreighter()).resolves.toEqual({
      status: 'connected',
      address: ADDRESS,
      message: null,
      networkPassphrase: TEST_PASSPHRASE,
    });
  });

  it('connectFreighter reports declined access as an error state', async () => {
    vi.mocked(requestAccess).mockResolvedValue({
      address: '',
      error: { code: 4001, message: 'User declined access' },
    });

    await expect(connectFreighter()).resolves.toEqual({
      status: 'error',
      address: null,
      message: 'Wallet access was not granted.',
    });
  });
});
