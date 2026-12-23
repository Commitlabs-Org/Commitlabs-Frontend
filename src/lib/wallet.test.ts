import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  BASE_RESERVE_FALLBACK_STROOPS,
  FEE_BUFFER_STROOPS,
  fetchSpendableXlm,
  fetchXlmBalance,
  spendableNative,
  type HorizonAccount,
} from './wallet';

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
