'use client';

import { useState } from 'react';
import { formatAmount, penaltyOf } from '@/lib/amount';
import { projectedYield, type Commitment } from '@/lib/commitments';
import { useWallet } from '@/components/WalletProvider';
import { useProtocolStatus } from '@/components/ProtocolStatusProvider';
import { useProtocolParams } from '@/lib/protocol';
import {
  COVERAGE_WARNING_MESSAGE,
  getActionPauseReason,
  isActionBlocked,
  isPayoutUncovered,
} from '@/lib/soroban/protocol-policy';
import { CONTRACT_ERRORS, EscrowErrorCode, TxError } from '@/lib/soroban/errors';
import type { DisputeRecord } from '@/lib/soroban/dispute';

export interface ExitSuccessNotice {
  commitmentId: string;
  asset: string;
  exitAmount: bigint;
  penaltyAmount: bigint;
  transactionHash: string;
}

export interface SettlementSuccessNotice {
  commitmentId: string;
  asset: string;
  settlementAmount: bigint;
  transactionHash: string;
}

export interface CommitmentActionsCallbacks {
  onUpdate?: (id: string, patch: Partial<Commitment>) => void;
  onAnnounce?: (message: string) => void;
  onAfterAction?: () => void | Promise<void>;
  onDisputeRecord?: (id: string, record: DisputeRecord | null) => void;
}

// Single source for the preview numbers shown in the exit dialog.
export function exitBreakdown(c: Commitment, gracePeriodSeconds = 0, now = Date.now()) {
  const principal = BigInt(c.amount);
  const inGracePeriod =
    gracePeriodSeconds > 0 && now <= c.createdAt + gracePeriodSeconds * 1000;
  const penaltyAmount = inGracePeriod ? 0n : penaltyOf(principal, c.penalty);
  return {
    principal,
    penaltyPct: inGracePeriod ? 0 : c.penalty,
    penaltyAmount,
    returned: principal - penaltyAmount,
    inGracePeriod,
  };
}

export function useCommitmentActions(
  commitment: Commitment | null = null,
  callbacks: CommitmentActionsCallbacks = {},
) {
  const { address } = useWallet();
  const protocolStatus = useProtocolStatus();
  const { params: protocolParams } = useProtocolParams();
  const gracePeriodSeconds = protocolParams.gracePeriodSeconds;
  const isPaused = protocolStatus.status === 'ok' && protocolStatus.paused;

  const exitBlocked = isActionBlocked('early_exit', isPaused);
  const exitPauseReason = getActionPauseReason('early_exit', isPaused);
  const partialExitBlocked = isActionBlocked('refund_partial', isPaused);
  const partialExitPauseReason = getActionPauseReason('refund_partial', isPaused);
  const settleBlocked = isActionBlocked('settle', isPaused);

  const [settlingIds, setSettlingIds] = useState<ReadonlySet<string>>(new Set());
  const [settleError, setSettleError] = useState<unknown>(null);
  const [settleResult, setSettleResult] = useState<SettlementSuccessNotice | null>(null);
  const [exitPending, setExitPending] = useState(false);
  const [exitError, setExitError] = useState<unknown>(null);
  const [exitResult, setExitResult] = useState<ExitSuccessNotice | null>(null);
  const [exitTarget, setExitTarget] = useState<Commitment | null>(null);
  const [disputeDialog, setDisputeDialog] = useState<Commitment | null>(null);
  const [partialExitDialog, setPartialExitDialog] = useState<Commitment | null>(null);
  const [disputeError, setDisputeError] = useState<unknown>(null);

  const update = (id: string, patch: Partial<Commitment>) => callbacks.onUpdate?.(id, patch);
  const announce = (message: string) => callbacks.onAnnounce?.(message);
  const afterAction = async () => {
    try {
      await callbacks.onAfterAction?.();
    } catch {
      // The action itself already succeeded on-chain; a refresh failure must not undo it.
    }
  };

  function payoutUncovered(c: Commitment): boolean {
    if (c.demo) return false;
    const accruedYield = BigInt(c.accrued_yield ?? c.accruedYield ?? projectedYield(c));
    return (
      protocolStatus.status === 'ok' &&
      isPayoutUncovered(accruedYield, protocolStatus.yieldPool)
    );
  }

  async function handleSettle(c: Commitment = commitment as Commitment) {
    if (!c) return;
    setSettleError(null);

    const isOnChain = !c.demo && /^\d+$/.test(c.id);
    if (!isOnChain) {
      update(c.id, { status: 'settled' });
      announce(`Commitment ${c.id} settled`);
      await afterAction();
      return;
    }

    if (payoutUncovered(c)) {
      const contractError = CONTRACT_ERRORS[EscrowErrorCode.InsufficientYieldPool];
      setSettleError(
        new TxError('contract', COVERAGE_WARNING_MESSAGE, {
          code: EscrowErrorCode.InsufficientYieldPool,
          hint: contractError.hint,
        }),
      );
      announce(`Commitment ${c.id} was not settled. ${COVERAGE_WARNING_MESSAGE}`);
      return;
    }

    if (!address || c.owner !== address) {
      setSettleError(
        new TxError('rejected', 'Connect the wallet that owns this commitment to settle it.'),
      );
      announce(`Commitment ${c.id} was not settled. Connect the owner wallet.`);
      return;
    }

    setSettlingIds((prev) => new Set(prev).add(c.id));
    try {
      const { settleCommitment } = await import('@/lib/soroban/escrow');
      const result = await settleCommitment({ commitmentId: c.id, caller: address });
      update(c.id, {
        status: 'settled',
        settlementAmount: result.settlementAmount.toString(),
        settlementTxHash: result.transactionHash,
      });
      setSettleResult({
        commitmentId: c.id,
        asset: c.asset,
        settlementAmount: result.settlementAmount,
        transactionHash: result.transactionHash,
      });
      announce(
        `Commitment ${c.id} settled: ${formatAmount(result.settlementAmount)} ${c.asset} paid`,
      );
      await afterAction();
    } catch (err) {
      setSettleError(err);
      announce(`Commitment ${c.id} was not settled.`);
    } finally {
      setSettlingIds((prev) => {
        const next = new Set(prev);
        next.delete(c.id);
        return next;
      });
    }
  }

  function requestExit(c: Commitment = commitment as Commitment) {
    if (!c) return;
    setExitError(null);
    setExitTarget(c);
  }

  function cancelExit() {
    setExitTarget(null);
  }

  async function earlyExit(c: Commitment = commitment as Commitment) {
    if (!c) return;
    if (exitBlocked) return;

    const isOnChain = !c.demo && /^\d+$/.test(c.id);
    if (!isOnChain) {
      update(c.id, { status: 'exited' });
      announce(`Commitment ${c.id} exited early`);
      await afterAction();
      return;
    }

    if (!address) {
      setExitError(new TxError('failed', 'Connect your wallet to exit this commitment on-chain.'));
      return;
    }

    setExitPending(true);
    setExitError(null);
    try {
      const { earlyExitCommitment } = await import('@/lib/soroban/escrow');
      const result = await earlyExitCommitment({ commitmentId: c.id, caller: address });
      update(c.id, {
        status: 'exited',
        exitAmount: result.exitAmount.toString(),
        exitPenaltyAmount: result.penaltyAmount.toString(),
        exitTxHash: result.transactionHash,
      });
      setExitResult({
        commitmentId: c.id,
        asset: c.asset,
        exitAmount: result.exitAmount,
        penaltyAmount: result.penaltyAmount,
        transactionHash: result.transactionHash,
      });
      announce(
        `Commitment ${c.id} exited early: ${formatAmount(result.exitAmount)} ${c.asset} returned, ${formatAmount(result.penaltyAmount)} ${c.asset} penalty paid`,
      );
      await afterAction();
    } catch (err) {
      setExitError(err);
    } finally {
      setExitPending(false);
    }
  }

  async function confirmExit() {
    if (!exitTarget) return;
    const c = exitTarget;
    await earlyExit(c);
    setExitTarget(null);
  }

  function openDispute(c: Commitment = commitment as Commitment) {
    if (!c) return;
    setDisputeError(null);
    setDisputeDialog(c);
  }

  function closeDispute() {
    setDisputeDialog(null);
  }

  async function handleDisputeOpened(c: Commitment) {
    setDisputeDialog(null);
    setDisputeError(null);
    update(c.id, { status: 'disputed' });
    announce(`Commitment ${c.id} is now disputed — funds are frozen until resolved.`);
    try {
      const { getDispute } = await import('@/lib/soroban/escrow');
      const record = await getDispute(c.id, address ?? undefined);
      callbacks.onDisputeRecord?.(c.id, record);
    } catch (err) {
      setDisputeError(err);
    }
    await afterAction();
  }

  function openPartialExit(c: Commitment = commitment as Commitment) {
    if (!c) return;
    setPartialExitDialog(c);
  }

  function closePartialExit() {
    setPartialExitDialog(null);
  }

  async function handlePartialExit(updated: Commitment) {
    setPartialExitDialog(null);
    let refreshed = updated;
    if (address && /^\d+$/.test(updated.id)) {
      try {
        const { getCommitment } = await import('@/lib/soroban/read');
        const onChain = await getCommitment(updated.id);
        refreshed = {
          ...updated,
          amount: onChain.amount.toString(),
          accrued_yield: onChain.accruedYield.toString(),
          status: onChain.amount === 0n ? 'exited' : updated.status,
        };
      } catch {
        // Keep the exact amount calculated from the successful transaction when
        // the follow-up read is temporarily unavailable.
      }
    }
    update(updated.id, refreshed);
    announce(`Commitment ${updated.id} partial exit confirmed`);
    await afterAction();
  }

  return {
    gracePeriodSeconds,
    isPaused,
    exitBlocked,
    exitPauseReason,
    partialExitBlocked,
    partialExitPauseReason,
    settleBlocked,
    settlingIds,
    settleError,
    settleResult,
    exitPending,
    exitError,
    exitResult,
    exitTarget,
    disputeDialog,
    partialExitDialog,
    disputeError,
    payoutUncovered,
    exitBreakdown: (c: Commitment, now = Date.now()) =>
      exitBreakdown(c, gracePeriodSeconds, now),
    handleSettle,
    requestExit,
    cancelExit,
    confirmExit,
    earlyExit,
    openDispute,
    closeDispute,
    handleDisputeOpened,
    openPartialExit,
    closePartialExit,
    handlePartialExit,
    clearSettleError: () => setSettleError(null),
    clearSettleResult: () => setSettleResult(null),
    clearExitError: () => setExitError(null),
    clearExitResult: () => setExitResult(null),
    clearDisputeError: () => setDisputeError(null),
  };
}
