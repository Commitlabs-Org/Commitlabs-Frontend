import { beforeEach, describe, expect, it, vi } from 'vitest';
import { scValToNative } from '@stellar/stellar-sdk';
import type { Commitment } from '@/lib/commitments';
import { getCommitment, simulateEscrowRead } from '../read';
import {
  listOwnerCommitmentIds,
  listOwnerCommitments,
  mergeCommitments,
  syncOwnerCommitments,
} from '../sync';
import type { OnChainCommitment } from '../read';

vi.mock('../read', async () => {
  const actual = await vi.importActual<typeof import('../read')>('../read');
  return {
    ...actual,
    getCommitment: vi.fn(),
    simulateEscrowRead: vi.fn(),
  };
});

const owner = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';

function chainRecord(id: string): OnChainCommitment {
  return {
    id,
    owner,
    asset: 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM',
    amount: 1n,
    accruedYield: 0n,
    risk: 'Balanced',
    status: 'Funded',
    maturity: 1_700_000_000n + 86_400n,
    penaltyBps: 0,
    complianceScore: 100,
    createdAt: 1_700_000_000n,
    metadata: {},
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('listOwnerCommitmentIds', () => {
  it('pages through 250 IDs with the contract limit, then stops on an empty page', async () => {
    vi.mocked(simulateEscrowRead)
      .mockResolvedValueOnce(Array.from({ length: 100 }, (_, index) => BigInt(index)))
      .mockResolvedValueOnce(Array.from({ length: 100 }, (_, index) => BigInt(index + 100)))
      .mockResolvedValueOnce(Array.from({ length: 50 }, (_, index) => BigInt(index + 200)))
      .mockResolvedValueOnce([]);

    const ids = await listOwnerCommitmentIds(owner);

    expect(ids).toHaveLength(250);
    expect(ids[0]).toBe('0');
    expect(ids[249]).toBe('249');
    expect(simulateEscrowRead).toHaveBeenCalledTimes(4);
    for (const [, args] of vi.mocked(simulateEscrowRead).mock.calls) {
      expect(scValToNative(args[2]!)).toBe(100);
    }
    expect(vi.mocked(simulateEscrowRead).mock.calls.map(([, args]) => scValToNative(args[1]!))).toEqual([
      0,
      100,
      200,
      250,
    ]);
  });

  it('rejects malformed page results instead of silently treating them as empty', async () => {
    vi.mocked(simulateEscrowRead).mockResolvedValueOnce(null);
    await expect(listOwnerCommitmentIds(owner)).rejects.toThrow(/Expected a page/);
  });

  it('fetches each full commitment after collecting the owner IDs', async () => {
    vi.mocked(simulateEscrowRead)
      .mockRejectedValueOnce(new Error('HostError: Error(WasmVm, MissingValue)'))
      .mockResolvedValueOnce([1n, 2n])
      .mockResolvedValueOnce([]);
    vi.mocked(getCommitment).mockImplementation(async (id) => chainRecord(String(id)));

    const commitments = await listOwnerCommitments(owner);

    expect(commitments.map((commitment) => commitment.id)).toEqual(['1', '2']);
    expect(getCommitment).toHaveBeenNthCalledWith(1, '1', undefined);
    expect(getCommitment).toHaveBeenNthCalledWith(2, '2', undefined);
  });
});

describe('listOwnerCommitments', () => {
  function rawChainRecord(id: number) {
    return {
      id: BigInt(id),
      owner,
      asset: 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM',
      amount: 1n,
      accrued_yield: 0n,
      risk: 'Balanced',
      status: 'Funded',
      maturity: 1_700_000_000n + 86_400n,
      penalty_bps: 0,
      compliance_score: 100,
      created_at: 1_700_000_000n,
      metadata: {},
    };
  }

  it('uses paged full-record reads and makes 3 simulate calls for 60 commitments', async () => {
    vi.mocked(simulateEscrowRead)
      .mockResolvedValueOnce(Array.from({ length: 25 }, (_, i) => rawChainRecord(i)))
      .mockResolvedValueOnce(Array.from({ length: 25 }, (_, i) => rawChainRecord(i + 25)))
      .mockResolvedValueOnce(Array.from({ length: 10 }, (_, i) => rawChainRecord(i + 50)));

    const commitments = await listOwnerCommitments(owner);

    expect(commitments).toHaveLength(60);
    expect(commitments[0]?.id).toBe('0');
    expect(commitments[59]?.id).toBe('59');
    expect(simulateEscrowRead).toHaveBeenCalledTimes(3);
    expect(getCommitment).not.toHaveBeenCalled();

    const calls = vi.mocked(simulateEscrowRead).mock.calls;
    expect(calls.map(([fn]) => fn)).toEqual([
      'get_user_commitments_page',
      'get_user_commitments_page',
      'get_user_commitments_page',
    ]);
    expect(calls.map(([, args]) => scValToNative(args[1]!))).toEqual([0, 25, 50]);
    expect(calls.map(([, args]) => scValToNative(args[2]!))).toEqual([25, 25, 25]);
  });

  it('falls back when method missing', async () => {
    vi.mocked(simulateEscrowRead)
      .mockRejectedValueOnce(new Error("Function 'get_user_commitments_page' not found"))
      .mockResolvedValueOnce([10n, 11n])
      .mockResolvedValueOnce([]);
    vi.mocked(getCommitment).mockImplementation(async (id) => chainRecord(String(id)));

    const commitments = await listOwnerCommitments(owner);

    expect(commitments.map((c) => c.id)).toEqual(['10', '11']);
    expect(getCommitment).toHaveBeenCalledTimes(2);
  });

  it('fallback never exceeds 5 concurrent reads', async () => {
    const ids = Array.from({ length: 12 }, (_, i) => BigInt(i));
    vi.mocked(simulateEscrowRead)
      .mockRejectedValueOnce(new Error('HostError: Error(WasmVm, MissingValue)'))
      .mockResolvedValueOnce(ids)
      .mockResolvedValueOnce([]);

    let inFlight = 0;
    let maxInFlight = 0;
    vi.mocked(getCommitment).mockImplementation(async (id) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 10));
      inFlight -= 1;
      return chainRecord(String(id));
    });

    const commitments = await listOwnerCommitments(owner);

    expect(commitments).toHaveLength(12);
    expect(commitments.map((c) => c.id)).toEqual(ids.map((id) => id.toString()));
    expect(maxInFlight).toBeLessThanOrEqual(5);
    expect(maxInFlight).toBeGreaterThan(1);
  });
});

describe('mergeCommitments', () => {
  const local: Commitment = {
    id: '00042',
    type: 'safe',
    asset: 'USDC',
    amount: '10000000',
    durationDays: 14,
    maxLoss: 2,
    penalty: 2,
    apy: 5,
    createdAt: 1,
    status: 'active',
    owner: 'GOWNER',
    txHash: 'local-tx',
  };
  const demo: Commitment = { ...local, id: 'CMT-DEMO', demo: true };
  const chain: Commitment = { ...local, id: '42', status: 'settled', txHash: null };

  it('is idempotent and keeps demo records while chain status overrides stale local status', () => {
    const once = mergeCommitments([local, demo], [chain]);
    const twice = mergeCommitments(once, [chain]);

    expect(twice).toEqual(once);
    expect(twice).toHaveLength(2);
    expect(twice[0]).toMatchObject({ id: '42', status: 'settled', txHash: 'local-tx' });
    expect(twice[1]).toEqual(demo);
  });
});

describe('syncOwnerCommitments cache', () => {
  it('reuses the successful in-memory sync for the same owner', async () => {
    vi.mocked(simulateEscrowRead).mockResolvedValueOnce([]);

    await syncOwnerCommitments(owner);
    await syncOwnerCommitments(owner);

    expect(simulateEscrowRead).toHaveBeenCalledTimes(1);
    expect(getCommitment).not.toHaveBeenCalled();
  });
});
