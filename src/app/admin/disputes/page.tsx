'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useWallet } from '@/components/WalletProvider';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { TxErrorNotice } from '@/components/TxErrorNotice';
import { getAdmin } from '@/lib/soroban/admin';
import { resolveDispute } from '@/lib/soroban/escrow';
import { explorerTx } from '@/lib/config';
import { formatAmount } from '@/lib/amount';
import {
  loadDisputedCommitments,
  type DisputedCommitmentItem,
} from './dispute-queue';
import { DisputeQueueList } from './DisputeQueueList';
import { DisputeDetailDrawer } from './DisputeDetailDrawer';

interface PendingResolution {
  item: DisputedCommitmentItem;
  releaseToOwner: boolean;
}

interface ResolutionOutcome {
  commitmentId: string;
  releaseToOwner: boolean;
  transactionHash: string;
  paidAmount: bigint | null;
}

export default function AdminDisputesPage() {
  const { status: walletStatus, address } = useWallet();

  const [adminAddress, setAdminAddress] = useState<string | null>(null);
  const [adminLoading, setAdminLoading] = useState(true);

  const [items, setItems] = useState<DisputedCommitmentItem[]>([]);
  const [queueLoading, setQueueLoading] = useState(false);
  const [queueError, setQueueError] = useState<string | null>(null);

  const [selectedItem, setSelectedItem] = useState<DisputedCommitmentItem | null>(null);
  const [pendingResolution, setPendingResolution] = useState<PendingResolution | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [resolveError, setResolveError] = useState<unknown | null>(null);
  const [outcome, setOutcome] = useState<ResolutionOutcome | null>(null);

  useEffect(() => {
    let active = true;
    setAdminLoading(true);
    getAdmin()
      .then((admin) => {
        if (active) setAdminAddress(admin);
      })
      .catch(() => {
        if (active) setAdminAddress(null);
      })
      .finally(() => {
        if (active) setAdminLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const isConnected = walletStatus === 'connected' && Boolean(address);
  const isAdmin =
    isConnected &&
    Boolean(adminAddress) &&
    Boolean(address) &&
    adminAddress!.toUpperCase() === address!.toUpperCase();

  const fetchQueue = useCallback(async () => {
    setQueueLoading(true);
    setQueueError(null);
    try {
      const disputes = await loadDisputedCommitments();
      setItems(disputes);
    } catch (err) {
      setQueueError(
        err instanceof Error ? err.message : 'Failed to load disputed commitments from chain.',
      );
    } finally {
      setQueueLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!adminLoading && isAdmin) {
      void fetchQueue();
    }
  }, [adminLoading, isAdmin, fetchQueue]);

  const handleConfirmResolve = async () => {
    if (!pendingResolution || !address) return;
    setIsSubmitting(true);
    setResolveError(null);

    try {
      const result = await resolveDispute({
        commitmentId: pendingResolution.item.commitmentId,
        caller: address,
        releaseToOwner: pendingResolution.releaseToOwner,
      });

      setOutcome({
        commitmentId: pendingResolution.item.commitmentId,
        releaseToOwner: result.releaseToOwner,
        transactionHash: result.transactionHash,
        paidAmount: result.paidAmount,
      });
      setItems((prev) =>
        prev.filter((entry) => entry.commitmentId !== pendingResolution.item.commitmentId),
      );
      setPendingResolution(null);
      setSelectedItem(null);
      await fetchQueue();
    } catch (err) {
      setResolveError(err);
      setPendingResolution(null);
    } finally {
      setIsSubmitting(false);
    }
  };

  if (adminLoading) {
    return (
      <div className="page container">
        <div className="section">
          <h1>Dispute Resolution Queue</h1>
          <div className="card" role="status">
            <p className="muted">Verifying on-chain administrator permissions...</p>
          </div>
        </div>
      </div>
    );
  }

  if (!isAdmin) {
    return (
      <div className="page container narrow">
        <div className="section">
          <h1>Dispute Resolution Queue</h1>
          <div className="card" role="alert" data-testid="admin-access-denied">
            <h2>Access denied</h2>
            <p className="muted">
              {!isConnected
                ? 'Connect the on-chain contract administrator wallet to inspect and resolve disputed commitments.'
                : 'Your connected wallet is not the on-chain contract administrator. Only the admin can view dispute actions and resolve disputes.'}
            </p>
            {adminAddress && (
              <p className="small muted" style={{ marginTop: '12px' }}>
                On-chain admin: <code>{adminAddress}</code>
              </p>
            )}
            <div className="row" style={{ marginTop: '16px' }}>
              <Link href="/admin" className="btn btn-ghost">
                Back to Admin Overview
              </Link>
              <Link href="/dashboard" className="btn btn-ghost">
                Go to Dashboard
              </Link>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="page container">
      <div className="section">
        <div className="row between wrap">
          <div>
            <h1>Dispute Resolution Queue</h1>
            <p className="muted">
              Inspect open on-chain disputes and release or refund frozen commitments.
            </p>
          </div>
          <div className="row">
            <Link href="/admin" className="btn btn-ghost">
              Admin Overview
            </Link>
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => void fetchQueue()}
              disabled={queueLoading}
            >
              {queueLoading ? 'Refreshing...' : 'Refresh queue'}
            </button>
          </div>
        </div>

        {resolveError != null && (
          <div style={{ marginBottom: '20px' }}>
            <TxErrorNotice error={resolveError} />
          </div>
        )}

        {outcome && (
          <div
            className="notice"
            role="status"
            data-testid="resolution-success-banner"
            style={{
              marginBottom: '20px',
              borderColor: 'var(--ok)',
              color: 'var(--ok)',
              background: 'var(--ok-soft)',
            }}
          >
            <p style={{ margin: 0 }}>
              <strong>Commitment #{outcome.commitmentId} resolved:</strong>{' '}
              {outcome.releaseToOwner
                ? 'Released to owner.'
                : 'Refunded to owner with penalty applied.'}
              {outcome.paidAmount !== null && ` Payout: ${formatAmount(outcome.paidAmount)}.`}
            </p>
            <p style={{ margin: '6px 0 0' }}>
              <a
                href={explorerTx(outcome.transactionHash)}
                target="_blank"
                rel="noopener noreferrer"
              >
                View transaction on stellar.expert
              </a>
            </p>
          </div>
        )}

        {queueError && (
          <div className="notice" role="alert" style={{ marginBottom: '20px' }}>
            <p style={{ margin: 0 }}>{queueError}</p>
            <div style={{ marginTop: '10px' }}>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => void fetchQueue()}
              >
                Retry
              </button>
            </div>
          </div>
        )}

        {queueLoading && items.length === 0 ? (
          <div className="card" role="status">
            <p className="muted">Loading disputed commitments...</p>
          </div>
        ) : !queueError ? (
          <DisputeQueueList
            items={items}
            selectedId={selectedItem?.commitmentId ?? null}
            onSelect={(item) => {
              setResolveError(null);
              setSelectedItem(item);
            }}
          />
        ) : null}
      </div>

      <DisputeDetailDrawer
        item={selectedItem}
        disabled={isSubmitting}
        onClose={() => setSelectedItem(null)}
        onResolveRequest={(item, releaseToOwner) => {
          setResolveError(null);
          setPendingResolution({ item, releaseToOwner });
        }}
      />

      <ConfirmDialog
        open={pendingResolution !== null}
        title={
          pendingResolution?.releaseToOwner
            ? `Release commitment #${pendingResolution.item.commitmentId} to owner?`
            : pendingResolution
              ? `Refund commitment #${pendingResolution.item.commitmentId} with penalty?`
              : 'Confirm Dispute Resolution'
        }
        description={
          pendingResolution?.releaseToOwner
            ? `This submits resolve_dispute(${pendingResolution.item.commitmentId}, true), releasing principal (plus accrued yield if matured) to ${pendingResolution.item.commitment.owner}.`
            : pendingResolution
              ? `This submits resolve_dispute(${pendingResolution.item.commitmentId}, false), applying the ${(pendingResolution.item.commitment.penaltyBps / 100).toFixed(2)}% penalty, forfeiting yield, and refunding the remainder to ${pendingResolution.item.commitment.owner}.`
              : undefined
        }
        confirmLabel={
          pendingResolution?.releaseToOwner ? 'Release to owner' : 'Refund with penalty'
        }
        destructive={pendingResolution ? !pendingResolution.releaseToOwner : false}
        pending={isSubmitting}
        onConfirm={handleConfirmResolve}
        onCancel={() => {
          if (!isSubmitting) setPendingResolution(null);
        }}
      />
    </div>
  );
}
