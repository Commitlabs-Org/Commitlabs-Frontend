import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { getAddress, getNetwork, requestAccess, signTransaction } from '@stellar/freighter-api';
import {
  connectFreighter,
  fetchXlmBalance,
  fetchSpendableXlm,
  spendableNative,
  getWalletAddress,
  getWalletNetworkPassphrase,
  signWithWallet,
  rememberWallet,
  forgetWallet,
  isWalletRemembered,
  getWalletAddressSilent,
  BASE_RESERVE_FALLBACK_STROOPS,
  FEE_BUFFER_STROOPS,
  type HorizonAccount,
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

describe('wallet.ts - spendableNative', () => {
  const BASE_RESERVE = 5_000_000n;

  function account(overrides: Partial<HorizonAccount> = {}): HorizonAccount {
    return {
      subentry_count: 0,
      num_sponsoring: 0,
      num_sponsored: 0,
      balances: [
        { asset_type: 'credit_alphanum4', balance: '500.00' },
        { asset_type: 'native', balance: '100', selling_liabilities: '0' },
      ],
      ...overrides,
    };
  }

  it('subtracts reserve for 3 subentries', () => {
    const result = spendableNative(account({ subentry_count: 3 }), BASE_RESERVE, 0n);
    // 100 XLM - (2 + 3) * 0.5 XLM
    expect(result).toBe(975_000_000n);
  });

  it('accounts for sponsoring and sponsored', () => {
    const result = spendableNative(
      account({ subentry_count: 2, num_sponsoring: 3, num_sponsored: 1 }),
      BASE_RESERVE,
      0n,
    );
    // 100 XLM - (2 + 2 + 3 - 1) * 0.5 XLM
    expect(result).toBe(970_000_000n);
  });

  it('subtracts selling liabilities', () => {
    const result = spendableNative(
      account({
        balances: [{ asset_type: 'native', balance: '100', selling_liabilities: '10.5' }],
      }),
      BASE_RESERVE,
      0n,
    );
    // 100 XLM - 2 * 0.5 XLM reserve - 10.5 XLM liabilities
    expect(result).toBe(885_000_000n);
  });

  it('subtracts the fee buffer', () => {
    const result = spendableNative(account(), BASE_RESERVE, FEE_BUFFER_STROOPS);
    expect(FEE_BUFFER_STROOPS).toBe(2_000_000n);
    expect(result).toBe(988_000_000n);
  });

  it('clamps at zero', () => {
    const result = spendableNative(
      account({
        subentry_count: 50,
        balances: [{ asset_type: 'native', balance: '1', selling_liabilities: '2' }],
      }),
      BASE_RESERVE,
      FEE_BUFFER_STROOPS,
    );
    expect(result).toBe(0n);
  });

  it('treats a missing native balance as zero and clamps', () => {
    expect(spendableNative({ balances: [] }, BASE_RESERVE, 0n)).toBe(0n);
    expect(spendableNative(null, BASE_RESERVE, 0n)).toBe(0n);
  });
});

describe('wallet.ts - fetchSpendableXlm', () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  function horizonMock(options: {
    accountStatus?: number;
    ledgerStatus?: number;
    baseReserve?: number;
  }) {
    return vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/ledgers')) {
        if (options.ledgerStatus && options.ledgerStatus !== 200) {
          return {
            ok: false,
            status: options.ledgerStatus,
            statusText: 'Error',
            json: async () => ({ error: 'ledger unavailable' }),
          };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            _embedded: {
              records: [{ base_reserve_in_stroops: options.baseReserve ?? 5_000_000 }],
            },
          }),
        };
      }
      if (options.accountStatus && options.accountStatus !== 200) {
        return {
          ok: false,
          status: options.accountStatus,
          statusText: options.accountStatus === 404 ? 'Not Found' : 'Error',
          json: async () => ({ status: options.accountStatus }),
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          subentry_count: 3,
          num_sponsoring: 0,
          num_sponsored: 0,
          balances: [{ asset_type: 'native', balance: '100', selling_liabilities: '0' }],
        }),
      };
    });
  }

  it('reads the live base reserve and computes spendable stroops', async () => {
    global.fetch = horizonMock({ baseReserve: 10_000_000 }) as unknown as typeof fetch;

    const res = await fetchSpendableXlm('GADDRESS');

    expect(res.status).toBe('success');
    if (res.status === 'success') {
      // 100 XLM - 5 slots * 1 XLM - fee buffer
      expect(res.spendable).toBe(1_000_000_000n - 50_000_000n - FEE_BUFFER_STROOPS);
      expect(res.baseReserveStroops).toBe(10_000_000n);
    }
  });

  it('falls back to 5,000,000 stroops when the ledger read fails', async () => {
    global.fetch = horizonMock({ ledgerStatus: 500 }) as unknown as typeof fetch;

    const res = await fetchSpendableXlm('GADDRESS');

    expect(res.status).toBe('success');
    if (res.status === 'success') {
      expect(res.baseReserveStroops).toBe(BASE_RESERVE_FALLBACK_STROOPS);
      expect(res.spendable).toBe(1_000_000_000n - 25_000_000n - FEE_BUFFER_STROOPS);
    }
  });

  it('keeps the unfunded friendbot path on 404', async () => {
    global.fetch = horizonMock({ accountStatus: 404 }) as unknown as typeof fetch;

    const res = await fetchSpendableXlm('GADDRESS');

    expect(res.status).toBe('unfunded');
    if (res.status === 'unfunded') {
      expect(res.friendbotUrl).toContain('GADDRESS');
    }
  });

  it('maps account errors to retryable error results', async () => {
    global.fetch = horizonMock({ accountStatus: 500 }) as unknown as typeof fetch;

    const res = await fetchSpendableXlm('GADDRESS');

    expect(res.status).toBe('error');
    if (res.status === 'error') {
      expect(res.canRetry).toBe(true);
      expect(res.kind).toBe('http');
    }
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

describe('wallet.ts - persistence helpers', () => {
  const storageKey = 'commitlabs_wallet_remembered';

  beforeEach(() => {
    localStorage.clear();
  });

  it('rememberWallet writes the flag to localStorage', () => {
    rememberWallet();
    expect(localStorage.getItem(storageKey)).toBe('1');
  });

  it('forgetWallet removes the flag from localStorage', () => {
    localStorage.setItem(storageKey, '1');
    forgetWallet();
    expect(localStorage.getItem(storageKey)).toBeNull();
  });

  it('isWalletRemembered returns true when flag is present', () => {
    localStorage.setItem(storageKey, '1');
    expect(isWalletRemembered()).toBe(true);
  });

  it('isWalletRemembered returns false when flag is absent', () => {
    expect(isWalletRemembered()).toBe(false);
  });

  it('isWalletRemembered returns false after forgetWallet', () => {
    rememberWallet();
    forgetWallet();
    expect(isWalletRemembered()).toBe(false);
  });
});

describe('wallet.ts - getWalletAddressSilent', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('returns the address when Freighter is authorised', async () => {
    vi.mocked(getAddress).mockResolvedValue({ address: 'GADDR_SILENT' });
    await expect(getWalletAddressSilent()).resolves.toBe('GADDR_SILENT');
  });

  it('returns null when Freighter returns an error', async () => {
    vi.mocked(getAddress).mockResolvedValue({
      address: '',
      error: { code: 4001, message: 'Not authorised' },
    });
    await expect(getWalletAddressSilent()).resolves.toBeNull();
  });

  it('returns null when Freighter is unavailable (import throws)', async () => {
    vi.mocked(getAddress).mockRejectedValue(new Error('Extension not found'));
    await expect(getWalletAddressSilent()).resolves.toBeNull();
  });

  it('returns null when address is empty string', async () => {
    vi.mocked(getAddress).mockResolvedValue({ address: '' });
    await expect(getWalletAddressSilent()).resolves.toBeNull();
  });
});
