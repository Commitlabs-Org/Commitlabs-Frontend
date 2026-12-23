'use client';

import { useEffect, useMemo, useState } from 'react';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { DisputeDialog } from '@/components/DisputeDialog';
import { PartialExitDialog } from '@/components/PartialExitDialog';
import { TxErrorNotice } from '@/components/TxErrorNotice';
import { useWallet } from '@/components/WalletProvider';
import { useCommitmentActions } from '@/components/useCommitmentActions';
import { formatAmount } from '@/lib/amount';
import { fromOnChain } from '@/lib/commitments';
import { COVERAGE_WARNING_MESSAGE } from '@/lib/soroban/protocol-policy';
import type { OnChainCommitment } from '@/lib/soroban/read';

export interface OwnerActionsProps {
  commitment: OnChainCommitment;
  onUpdated: () => void | Promise<void>;
  onAnnounce: (message: string) => void;
}

export function OwnerActions({ commitment, onUpdated, onAnnounce }: OwnerActionsProps) {
  const { address } = useWallet();
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, []);

  const isOwner = Boolean(address && address === commitment.owner);
  const model = useMemo(() => {
    if (!isOwner) return null;
    try {
      return {
        ...fromOnChain({
          ...commitment,
          amount: BigInt(commitment.amount),
          accruedYield: BigInt(commitment.accruedYield),
          maturity: BigInt(commitment.maturity),
          createdAt: BigInt(commitment.createdAt),
        }),
        id: commitment.id,
      };
    } catch {
      return null;
    }
  }, [commitment, isOwner]);

  const actions = useCommitmentActions(model, {
    onAnnounce,
    onAfterAction: onUpdated,
  });

  if (!model || !isOwner) return null;

  const funded = commitment.status === 'Funded';
  const matured = Number(commitment.maturity) * 1000 <= now;
  const canSettle = funded && matured;
  const canExit = funded && !matured;
  const canDispute = funded;
  const settleUncovered = actions.payoutUncovered(model);
  const settleDisabled =
    !canSettle || actions.settlingIds.has(model.id) || settleUncovered || actions.settleBlocked;

  const breakdown = actions.exitTarget ? actions.exitBreakdown(actions.exitTarget) : null;

  return (
    <section className="card mt" aria-labelledby="owner-actions-heading">
      <h2 id="owner-actions-heading">Owner actions</h2>
      {!funded && (
        <p className="muted small">
          Actions are available once the commitment is funded and still active.
        </p>
      )}
      <div className="row wrap" style={{ alignItems: 'center', gap: '8px' }}>
        <button
          type="button"
          className="btn btn-primary"
          disabled={settleDisabled}
          title={settleUncovered ? COVERAGE_WARNING_MESSAGE : undefined}
          onClick={() => void actions.handleSettle(model)}
        >
          {actions.settlingIds.has(model.id) ? 'Settling...' : 'Settle'}
        </button>
        <button
          type="button"
          className="btn btn-ghost"
          disabled={!canExit || actions.exitBlocked}
          title={
            actions.exitBlocked
              ? actions.exitPauseReason
              : !canExit && funded
                ? 'Early exit is only available before maturity.'
                : undefined
          }
          onClick={() => actions.requestExit(model)}
        >
          Early exit
        </button>
        <button
          type="button"
          className="btn btn-ghost"
          disabled={!canExit || actions.partialExitBlocked}
          title={
            actions.partialExitBlocked
              ? actions.partialExitPauseReason
              : !canExit && funded
                ? 'Partial exit is only available before maturity.'
                : undefined
          }
          onClick={() => actions.openPartialExit(model)}
        >
          Partial exit
        </button>
        <button
          type="button"
          className="btn btn-ghost"
          disabled={!canDispute}
          onClick={() => actions.openDispute(model)}
        >
          Report a problem
        </button>
      </div>
      {funded && matured && settleUncovered && (
        <span className="err small" role="status">
          {COVERAGE_WARNING_MESSAGE}
        </span>
      )}
      {canExit && actions.exitBlocked && (
        <span className="err small" role="status">
          {actions.exitPauseReason}
        </span>
      )}

      {actions.exitError != null && (
        <div className="notice" role="alert">
          <TxErrorNotice error={actions.exitError} />
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            style={{ marginLeft: '10px' }}
            onClick={actions.clearExitError}
          >
            Dismiss
          </button>
        </div>
      )}
      {actions.settleError != null && (
        <div className="notice" role="alert">
          <TxErrorNotice error={actions.settleError} />
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            style={{ marginLeft: '10px' }}
            onClick={actions.clearSettleError}
          >
            Dismiss
          </button>
        </div>
      )}
      {actions.disputeError != null && (
        <div className="notice" role="alert">
          <TxErrorNotice error={actions.disputeError} />
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            style={{ marginLeft: '10px' }}
            onClick={actions.clearDisputeError}
          >
            Dismiss
          </button>
        </div>
      )}

      <ConfirmDialog
        open={!!actions.exitTarget}
        title="Exit early?"
        description={
          breakdown?.inGracePeriod
            ? 'This commitment is within the grace period, so the early exit penalty is waived. This action cannot be undone.'
            : 'Exiting early forfeits part of your principal and cannot be undone.'
        }
        confirmLabel="Exit early"
        cancelLabel="Keep commitment"
        pending={actions.exitPending}
        destructive
        onConfirm={() => void actions.confirmExit()}
        onCancel={actions.cancelExit}
      >
        {actions.exitTarget && breakdown && (
          <dl className="dialog-breakdown">
            <dt>Principal</dt>
            <dd>
              {formatAmount(breakdown.principal)} {actions.exitTarget.asset}
            </dd>
            <dt>Penalty</dt>
            <dd>
              {breakdown.inGracePeriod
                ? '0% (waived by grace period)'
                : `${breakdown.penaltyPct}%`}
            </dd>
            <dt>Penalty amount</dt>
            <dd>
              {formatAmount(breakdown.penaltyAmount)} {actions.exitTarget.asset}
            </dd>
            <dt>Amount returned</dt>
            <dd>
              {formatAmount(breakdown.returned)} {actions.exitTarget.asset}
            </dd>
          </dl>
        )}
      </ConfirmDialog>

      {actions.disputeDialog && (
        <DisputeDialog
          open
          commitment={actions.disputeDialog}
          onClose={actions.closeDispute}
          onSuccess={actions.handleDisputeOpened}
        />
      )}

      <PartialExitDialog
        open={!!actions.partialExitDialog}
        commitment={actions.partialExitDialog}
        paused={actions.isPaused}
        onClose={actions.closePartialExit}
        onSuccess={actions.handlePartialExit}
      />
    </section>
  );
}
