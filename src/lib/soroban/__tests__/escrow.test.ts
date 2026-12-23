import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Keypair, nativeToScVal, scValToNative } from '@stellar/stellar-sdk';
import {
  openDispute,
  getDispute,
  resolveDispute,
  decodeDisputeRecord,
  DisputeCategory,
  decodePendingTransfer,
  getPendingOwner,
  proposeTransfer,
  acceptTransfer,
  cancelTransfer,
  earlyExitCommitment,
  decodeEarlyExitResult,
  settleCommitment,
  decodeSettlementResult,
  cancelCommitment,
} from '../escrow';
import { invokeContract, simulateRead } from '../tx';

vi.mock('../tx', () => ({
  invokeContract: vi.fn(),
  simulateRead: vi.fn(),
}));

const caller = 'GDVEU3DD4KOFECV66VIHWEZOYX4ZKR3WV27L464SIIPOU2IUI3JCZA57';

beforeEach(() => {
  vi.resetAllMocks();
});

describe('openDispute', () => {
  it('rejects empty reasons', async () => {
    await expect(openDispute({ commitmentId: 'CMT-1', caller, reason: '' })).rejects.toThrow(
      'Please describe the problem you want to report.',
    );
  });

  it('rejects over-long reasons', async () => {
    await expect(
      openDispute({ commitmentId: 'CMT-1', caller, reason: 'x'.repeat(1001) }),
    ).rejects.toThrow(/1000 characters/);
  });

  it('rejects non-on-chain commitment ids', async () => {
    await expect(openDispute({ commitmentId: 'not-an-id', caller, reason: 'problem' })).rejects.toThrow(
      'not on-chain',
    );
  });

  it('submits dispute_with_category with the selected category as the third argument', async () => {
    vi.mocked(invokeContract).mockResolvedValue({ transactionHash: 'abc' });
    const res = await openDispute({
      commitmentId: '1',
      caller,
      category: DisputeCategory.FraudSuspicion,
      reason: 'the payout did not match the agreed amount',
    });
    expect(res.transactionHash).toBe('abc');
    expect(invokeContract).toHaveBeenCalledTimes(1);
    const call = vi.mocked(invokeContract).mock.calls[0]![0];
    expect(call.method).toBe('dispute_with_category');
    expect(call.source).toBe(caller);
    expect(call.signer).toBe(caller);
    expect(call.args).toHaveLength(4);
    expect(scValToNative(call.args[0]!)).toBe(1n);
    expect(scValToNative(call.args[1]!)).toBe(caller);
    expect(scValToNative(call.args[2]!)).toBe(DisputeCategory.FraudSuspicion);
    expect(scValToNative(call.args[3]!)).toBe('the payout did not match the agreed amount');
  });

  it('defaults category to Other when omitted', async () => {
    vi.mocked(invokeContract).mockResolvedValue({ transactionHash: 'abc' });
    await openDispute({
      commitmentId: '1',
      caller,
      reason: 'the payout did not match the agreed amount',
    });
    const call = vi.mocked(invokeContract).mock.calls[0]![0];
    expect(call.method).toBe('dispute_with_category');
    expect(scValToNative(call.args[2]!)).toBe(DisputeCategory.Other);
  });

  it('falls back to legacy dispute when simulation reports dispute_with_category is missing', async () => {
    vi.mocked(invokeContract)
      .mockRejectedValueOnce(new Error('HostError: Error(WasmVm, MissingValue) function dispute_with_category not found'))
      .mockResolvedValueOnce({ transactionHash: 'legacy-tx' });

    const res = await openDispute({
      commitmentId: '1',
      caller,
      category: DisputeCategory.ValueMismatch,
      reason: 'legacy deployment test',
    });

    expect(res.transactionHash).toBe('legacy-tx');
    expect(invokeContract).toHaveBeenCalledTimes(2);
    const fallbackCall = vi.mocked(invokeContract).mock.calls[1]![0];
    expect(fallbackCall.method).toBe('dispute');
    expect(fallbackCall.args).toHaveLength(3);
    expect(scValToNative(fallbackCall.args[2]!)).toBe('legacy deployment test');
  });

  it('accepts a reason exactly at the limit', async () => {
    vi.mocked(invokeContract).mockResolvedValue({ transactionHash: 'abc' });
    await openDispute({ commitmentId: '1', caller, reason: 'x'.repeat(1000) });
    expect(invokeContract).toHaveBeenCalled();
  });
});

describe('getDispute', () => {
  it('returns null when simulation errors', async () => {
    vi.mocked(simulateRead).mockResolvedValue({ error: 'boom' });
    expect(await getDispute('1')).toBeNull();
  });

  it('returns null when there is no dispute record', async () => {
    vi.mocked(simulateRead).mockResolvedValue({ result: null });
    expect(await getDispute('1')).toBeNull();
  });

  it('decodes an Option::Some struct record with the contract field names', async () => {
    const now = Math.floor(Date.now() / 1000);
    vi.mocked(simulateRead).mockResolvedValue({
      result: nativeToScVal([
        {
          reason_category: DisputeCategory.ValueMismatch,
          reason_text: 'payout mismatch',
          disputed_at: BigInt(now),
          disputed_by: caller,
        },
      ]),
    } as any);
    const record = await getDispute('1');
    expect(record?.reasonCategory).toBe(DisputeCategory.ValueMismatch);
    expect(record?.reasonText).toBe('payout mismatch');
    expect(record?.disputedAt.getTime()).toBe(now * 1000);
    expect(record?.disputedBy).toBe(caller);
  });

  it('returns null for an Option::None (empty vec) result', async () => {
    vi.mocked(simulateRead).mockResolvedValue({ result: nativeToScVal([]) } as any);
    expect(await getDispute('1')).toBeNull();
  });

  it('decodes a positional dispute record', async () => {
    const now = Math.floor(Date.now() / 1000);
    vi.mocked(simulateRead).mockResolvedValue({
      result: nativeToScVal([
        DisputeCategory.FraudSuspicion,
        'The payout did not match the agreed amount.',
        BigInt(now),
        caller,
      ]),
    } as any);
    const record = await getDispute('1');
    expect(record?.reasonCategory).toBe(DisputeCategory.FraudSuspicion);
    expect(record?.reasonText).toBe('The payout did not match the agreed amount.');
    expect(record?.disputedAt.getTime()).toBe(now * 1000);
    expect(record?.disputedBy).toBe(caller);
  });

  it('treats unknown categories as Other', async () => {
    vi.mocked(simulateRead).mockResolvedValue({
      result: nativeToScVal([99, 'weird', BigInt(Math.floor(Date.now() / 1000)), caller]),
    } as any);
    const record = await getDispute('1');
    expect(record?.reasonCategory).toBe(DisputeCategory.Other);
  });
});

describe('resolveDispute', () => {
  it('rejects non-on-chain commitment ids', async () => {
    await expect(
      resolveDispute({ commitmentId: 'not-a-number', caller, releaseToOwner: true }),
    ).rejects.toThrow(/not on-chain/);
    expect(invokeContract).not.toHaveBeenCalled();
  });

  it('rejects empty caller address', async () => {
    await expect(
      resolveDispute({ commitmentId: '7', caller: '   ', releaseToOwner: true }),
    ).rejects.toThrow(/admin wallet address is required/i);
    expect(invokeContract).not.toHaveBeenCalled();
  });

  it('sends resolve_dispute(id, true) and decodes i128 payout when releasing to owner', async () => {
    vi.mocked(invokeContract).mockResolvedValue({
      transactionHash: 'tx-resolve-release',
      returnValue: nativeToScVal(10_500_000_000n, { type: 'i128' }),
    });

    const result = await resolveDispute({
      commitmentId: '42',
      caller,
      releaseToOwner: true,
    });

    expect(invokeContract).toHaveBeenCalledTimes(1);
    const call = vi.mocked(invokeContract).mock.calls[0]![0];
    expect(call.method).toBe('resolve_dispute');
    expect(call.source).toBe(caller);
    expect(call.signer).toBe(caller);
    expect(call.args).toHaveLength(2);
    expect(scValToNative(call.args[0]!)).toBe(42n);
    expect(scValToNative(call.args[1]!)).toBe(true);
    expect(result).toEqual({
      transactionHash: 'tx-resolve-release',
      releaseToOwner: true,
      paidAmount: 10_500_000_000n,
    });
  });

  it('sends resolve_dispute(id, false) and decodes i128 refund when refunding with penalty', async () => {
    vi.mocked(invokeContract).mockResolvedValue({
      transactionHash: 'tx-resolve-refund',
      returnValue: nativeToScVal(9_500_000_000n, { type: 'i128' }),
    });

    const result = await resolveDispute({
      commitmentId: '99',
      caller,
      releaseToOwner: false,
    });

    expect(invokeContract).toHaveBeenCalledTimes(1);
    const call = vi.mocked(invokeContract).mock.calls[0]![0];
    expect(call.method).toBe('resolve_dispute');
    expect(call.source).toBe(caller);
    expect(call.signer).toBe(caller);
    expect(call.args).toHaveLength(2);
    expect(scValToNative(call.args[0]!)).toBe(99n);
    expect(scValToNative(call.args[1]!)).toBe(false);
    expect(result).toEqual({
      transactionHash: 'tx-resolve-refund',
      releaseToOwner: false,
      paidAmount: 9_500_000_000n,
    });
  });

  it('returns paidAmount: null when returnValue is omitted', async () => {
    vi.mocked(invokeContract).mockResolvedValue({
      transactionHash: 'tx-resolve-no-retval',
    });

    const result = await resolveDispute({
      commitmentId: '12',
      caller,
      releaseToOwner: true,
    });

    expect(result).toEqual({
      transactionHash: 'tx-resolve-no-retval',
      releaseToOwner: true,
      paidAmount: null,
    });
  });

  it('exports decodeDisputeRecord for reuse', () => {
    const decoded = decodeDisputeRecord({
      reason_category: DisputeCategory.NonCompliance,
      reason_text: 'score dropped below threshold',
      disputed_at: 1700000000n,
      disputed_by: caller,
    });
    expect(decoded).toEqual({
      reasonCategory: DisputeCategory.NonCompliance,
      reasonText: 'score dropped below threshold',
      disputedAt: new Date(1700000000 * 1000),
      disputedBy: caller,
    });
  });
});

describe('earlyExitCommitment', () => {
  it('rejects non-on-chain commitment ids', async () => {
    await expect(earlyExitCommitment({ commitmentId: 'CMT-1', caller })).rejects.toThrow(
      'not on-chain',
    );
    expect(invokeContract).not.toHaveBeenCalled();
  });

  it('sends early_exit_commitment(id, caller) and decodes EarlyExitResult', async () => {
    vi.mocked(invokeContract).mockResolvedValue({
      transactionHash: 'tx-exit-123',
      returnValue: nativeToScVal({
        exit_amount: 9_500_000_000n,
        penalty_amount: 500_000_000n,
        final_status: 'Exited',
      }),
    });

    const res = await earlyExitCommitment({ commitmentId: '42', caller });
    expect(invokeContract).toHaveBeenCalledWith({
      method: 'early_exit_commitment',
      args: [expect.anything(), expect.anything()],
      source: caller,
      signer: caller,
    });
    expect(res).toEqual({
      transactionHash: 'tx-exit-123',
      exitAmount: 9_500_000_000n,
      penaltyAmount: 500_000_000n,
      finalStatus: 'Exited',
    });
  });

  it('throws when the transaction succeeds without a returnValue', async () => {
    vi.mocked(invokeContract).mockResolvedValue({ transactionHash: 'tx-no-val' });
    await expect(earlyExitCommitment({ commitmentId: '42', caller })).rejects.toThrow(
      /EarlyExitResult/,
    );
  });

  it('decodes positional EarlyExitResult tuples', () => {
    expect(decodeEarlyExitResult([9_000n, 1_000n, ['Exited']])).toEqual({
      exitAmount: 9_000n,
      penaltyAmount: 1_000n,
      finalStatus: 'Exited',
    });
  });
});

describe('settleCommitment', () => {
  it('rejects non-on-chain commitment ids', async () => {
    await expect(settleCommitment({ commitmentId: 'CMT-1', caller })).rejects.toThrow(
      'not on-chain',
    );
    expect(invokeContract).not.toHaveBeenCalled();
  });

  it('sends settle_commitment with a u64 id and caller address and decodes the settlement amount', async () => {
    vi.mocked(invokeContract).mockResolvedValue({
      transactionHash: 'tx-settle-123',
      returnValue: nativeToScVal({
        settlement_amount: 10_500_000_000n,
        final_status: 'SETTLED',
      }),
    });

    const res = await settleCommitment({ commitmentId: '42', caller });

    const call = vi.mocked(invokeContract).mock.calls[0]![0];
    expect(call.method).toBe('settle_commitment');
    expect(scValToNative(call.args[0]!)).toBe(42n);
    expect(scValToNative(call.args[1]!)).toBe(caller);
    expect(call.source).toBe(caller);
    expect(call.signer).toBe(caller);
    expect(res).toEqual({
      transactionHash: 'tx-settle-123',
      settlementAmount: 10_500_000_000n,
      finalStatus: 'SETTLED',
    });
  });

  it('uses the decoded return value supplied by invokeContract', async () => {
    vi.mocked(invokeContract).mockResolvedValue({
      transactionHash: 'tx-settle-456',
      decodedReturnValue: { settlement_amount: 7_000n, final_status: 'SETTLED' },
    });

    const res = await settleCommitment({ commitmentId: '7', caller });
    expect(res.settlementAmount).toBe(7_000n);
    expect(res.finalStatus).toBe('SETTLED');
  });

  it('throws when the transaction succeeds without a decodable result', async () => {
    vi.mocked(invokeContract).mockResolvedValue({ transactionHash: 'tx-no-val' });
    await expect(settleCommitment({ commitmentId: '42', caller })).rejects.toThrow(
      /could not be decoded/,
    );
  });

  it('decodes positional SettlementResult tuples', () => {
    expect(decodeSettlementResult([9_000n, ['SETTLED']])).toEqual({
      settlementAmount: 9_000n,
      finalStatus: 'SETTLED',
    });
  });
});

describe('cancelCommitment', () => {
  it('rejects non-on-chain commitment ids', async () => {
    await expect(cancelCommitment({ commitmentId: 'CMT-1', caller })).rejects.toThrow(
      'not on-chain',
    );
    expect(invokeContract).not.toHaveBeenCalled();
  });

  it('encodes the commitment id and caller for cancel_commitment', async () => {
    vi.mocked(invokeContract).mockResolvedValue({ transactionHash: 'tx-cancel-123' });

    const result = await cancelCommitment({ commitmentId: '42', caller });

    const call = vi.mocked(invokeContract).mock.calls[0]![0];
    expect(call.method).toBe('cancel_commitment');
    expect(scValToNative(call.args[0]!)).toBe(42n);
    expect(scValToNative(call.args[1]!)).toBe(caller);
    expect(call.source).toBe(caller);
    expect(call.signer).toBe(caller);
    expect(result).toEqual({ transactionHash: 'tx-cancel-123' });
  });
});

describe('decodePendingTransfer', () => {
  const recipient = 'GAJZR5RMNUNEK7CRXJVEWXZ5XUXWT7FJGILCDDOITF7EC26RPWJ4UVOE';
  const timestamp = 1735689600n;

  it('decodes Option::None (empty vec, null, undefined, none object) as null', () => {
    expect(decodePendingTransfer(null)).toBeNull();
    expect(decodePendingTransfer(undefined)).toBeNull();
    expect(decodePendingTransfer([])).toBeNull();
    expect(decodePendingTransfer({ none: true })).toBeNull();
    expect(decodePendingTransfer({})).toBeNull();
  });

  it('decodes Option::Some struct map with snake_case field names', () => {
    const record = decodePendingTransfer({
      to: recipient,
      expires_at: timestamp,
    });
    expect(record).not.toBeNull();
    expect(record?.to).toBe(recipient);
    expect(record?.rawExpiresAt).toBe(timestamp);
    expect(record?.expiresAt.getTime()).toBe(Number(timestamp) * 1000);
  });

  it('decodes Option::Some wrapped in single-element vec', () => {
    const record = decodePendingTransfer([
      {
        to: recipient,
        expires_at: timestamp,
      },
    ]);
    expect(record).not.toBeNull();
    expect(record?.to).toBe(recipient);
    expect(record?.rawExpiresAt).toBe(timestamp);
    expect(record?.expiresAt.getTime()).toBe(Number(timestamp) * 1000);
  });

  it('decodes Option::Some wrapped in { some: ... } object', () => {
    const record = decodePendingTransfer({
      some: {
        to: recipient,
        expires_at: timestamp,
      },
    });
    expect(record).not.toBeNull();
    expect(record?.to).toBe(recipient);
    expect(record?.rawExpiresAt).toBe(timestamp);
    expect(record?.expiresAt.getTime()).toBe(Number(timestamp) * 1000);
  });

  it('decodes positional pending transfer array [to, expires_at]', () => {
    const record = decodePendingTransfer([recipient, timestamp]);
    expect(record).not.toBeNull();
    expect(record?.to).toBe(recipient);
    expect(record?.rawExpiresAt).toBe(timestamp);
    expect(record?.expiresAt.getTime()).toBe(Number(timestamp) * 1000);
  });
});

describe('getPendingOwner', () => {
  const recipient = 'GAJZR5RMNUNEK7CRXJVEWXZ5XUXWT7FJGILCDDOITF7EC26RPWJ4UVOE';

  it('returns null when simulation errors', async () => {
    vi.mocked(simulateRead).mockResolvedValue({ error: 'Contract read failed' });
    expect(await getPendingOwner('1')).toBeNull();
  });

  it('returns null when there is no pending transfer record', async () => {
    vi.mocked(simulateRead).mockResolvedValue({ result: null });
    expect(await getPendingOwner('1')).toBeNull();
  });

  it('returns null for an invalid commitment ID', async () => {
    expect(await getPendingOwner('not-a-number')).toBeNull();
    expect(simulateRead).not.toHaveBeenCalled();
  });

  it('decodes an on-chain Option::Some pending transfer record', async () => {
    const timestamp = 1735689600n;
    vi.mocked(simulateRead).mockResolvedValue({
      result: nativeToScVal([
        {
          to: recipient,
          expires_at: timestamp,
        },
      ]),
    } as any);

    const record = await getPendingOwner('42');
    expect(record).not.toBeNull();
    expect(record?.to).toBe(recipient);
    expect(record?.rawExpiresAt).toBe(timestamp);
  });

  it('returns null for Option::None (empty vec)', async () => {
    vi.mocked(simulateRead).mockResolvedValue({
      result: nativeToScVal([]),
    } as any);

    const record = await getPendingOwner('42');
    expect(record).toBeNull();
  });
});

describe('proposeTransfer', () => {
  const newOwner = 'GD6ROJBYLKQMOW3E7N4M2YBPUHMZD7PL65VRHRMO24BOVSBV5H3BQRSL';

  it('rejects an invalid G-address before invoking transaction', async () => {
    await expect(
      proposeTransfer({ commitmentId: '1', caller, newOwner: 'invalid-address' }),
    ).rejects.toThrow(/Invalid Stellar address/);
    expect(invokeContract).not.toHaveBeenCalled();
  });

  it('rejects empty address', async () => {
    await expect(
      proposeTransfer({ commitmentId: '1', caller, newOwner: '' }),
    ).rejects.toThrow(/Invalid Stellar address/);
    expect(invokeContract).not.toHaveBeenCalled();
  });

  it('rejects non-numeric commitment id', async () => {
    await expect(
      proposeTransfer({ commitmentId: 'invalid-id', caller, newOwner }),
    ).rejects.toThrow(/not on-chain/);
    expect(invokeContract).not.toHaveBeenCalled();
  });

  it('submits transfer_ownership via invokeContract', async () => {
    vi.mocked(invokeContract).mockResolvedValue({ transactionHash: 'txhash123' });

    const result = await proposeTransfer({ commitmentId: '1', caller, newOwner });
    expect(result.transactionHash).toBe('txhash123');
    expect(invokeContract).toHaveBeenCalledWith({
      method: 'transfer_ownership',
      args: expect.any(Array),
      source: caller,
      signer: caller,
    });
  });
});

describe('acceptTransfer', () => {
  it('rejects non-numeric commitment id', async () => {
    await expect(
      acceptTransfer({ commitmentId: 'invalid-id', caller }),
    ).rejects.toThrow(/not on-chain/);
    expect(invokeContract).not.toHaveBeenCalled();
  });

  it('submits accept_ownership via invokeContract', async () => {
    vi.mocked(invokeContract).mockResolvedValue({ transactionHash: 'txaccept' });

    const result = await acceptTransfer({ commitmentId: '1', caller });
    expect(result.transactionHash).toBe('txaccept');
    expect(invokeContract).toHaveBeenCalledWith({
      method: 'accept_ownership',
      args: expect.any(Array),
      source: caller,
      signer: caller,
    });
  });
});

describe('cancelTransfer', () => {
  it('rejects non-numeric commitment id', async () => {
    await expect(
      cancelTransfer({ commitmentId: 'invalid-id', caller }),
    ).rejects.toThrow(/not on-chain/);
    expect(invokeContract).not.toHaveBeenCalled();
  });

  it('submits cancel_ownership_transfer via invokeContract', async () => {
    vi.mocked(invokeContract).mockResolvedValue({ transactionHash: 'txcancel' });

    const result = await cancelTransfer({ commitmentId: '1', caller });
    expect(result.transactionHash).toBe('txcancel');
    expect(invokeContract).toHaveBeenCalledWith({
      method: 'cancel_ownership_transfer',
      args: expect.any(Array),
      source: caller,
      signer: caller,
    });
  });
});
