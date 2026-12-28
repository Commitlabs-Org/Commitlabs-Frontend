'use client';

import React, { useEffect, useId, useState } from 'react';
import { formatAmount } from '@/lib/amount';
import { explorerTx } from '@/lib/config';
import { formatAbsoluteTime } from '@/lib/soroban/read';
import { DISPUTE_CATEGORY_LABELS, DisputeCategory } from '@/lib/soroban/dispute';
import {
  DRAWER_REASON_PREVIEW_LIMIT,
  truncateReason,
  type DisputedCommitmentItem,
} from './dispute-queue';

export interface DisputeDetailDrawerProps {
  item: DisputedCommitmentItem | null;
  disabled?: boolean;
  onClose: () => void;
  onResolveRequest: (item: DisputedCommitmentItem, releaseToOwner: boolean) => void;
}

export function DisputeDetailDrawer({
  item,
  disabled = false,
  onClose,
  onResolveRequest,
}: DisputeDetailDrawerProps) {
  const titleId = useId();
  const [expanded, setExpanded] = useState(false);

  useEffect(() => {
    setExpanded(false);
  }, [item?.commitmentId]);

  useEffect(() => {
    if (!item) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !disabled) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [item, disabled, onClose]);

  if (!item) return null;

  const rawReason = item.dispute?.reasonText || item.disputeEvent?.description || '';
  const truncated = truncateReason(rawReason, DRAWER_REASON_PREVIEW_LIMIT, false);
  const displayedReason = expanded ? rawReason.trim() : truncated.text;
  const category = item.dispute?.reasonCategory ?? DisputeCategory.Other;
  const categoryLabel =
    DISPUTE_CATEGORY_LABELS[category] ?? DISPUTE_CATEGORY_LABELS[DisputeCategory.Other];
  const disputedSeconds = item.dispute
    ? Math.floor(item.dispute.disputedAt.getTime() / 1000)
    : item.disputeEvent
      ? Math.floor(new Date(item.disputeEvent.at).getTime() / 1000)
      : 0;
  const disputedBy = item.dispute?.disputedBy || item.disputeEvent?.owner || item.commitment.owner;
  const penaltyPercent = (item.commitment.penaltyBps / 100).toFixed(2);

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 50,
        display: 'flex',
        justifyContent: 'flex-end',
        background: 'var(--dialog-backdrop)',
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget && !disabled) {
          onClose();
        }
      }}
    >
      <aside
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        style={{
          width: 'min(520px, 100vw)',
          height: '100%',
          overflowY: 'auto',
          background: 'var(--bg2)',
          borderLeft: '1px solid var(--line)',
          padding: '24px',
          display: 'flex',
          flexDirection: 'column',
          gap: '20px',
        }}
      >
        <div className="row between">
          <div>
            <h2 id={titleId} style={{ marginBottom: '4px' }}>
              Dispute #{item.commitmentId}
            </h2>
            <span className="badge disputed">Disputed</span>{' '}
            <span className="badge">{categoryLabel}</span>
          </div>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={onClose}
            disabled={disabled}
            aria-label="Close dispute details"
          >
            Close
          </button>
        </div>

        <section>
          <h3>Commitment Details</h3>
          <ul className="kv">
            <li>
              <span>Owner</span>
              <code style={{ wordBreak: 'break-all', textAlign: 'right' }}>
                {item.commitment.owner}
              </code>
            </li>
            <li>
              <span>Principal</span>
              <strong>{formatAmount(item.commitment.amount)}</strong>
            </li>
            <li>
              <span>Accrued Yield</span>
              <span>{formatAmount(item.commitment.accruedYield)}</span>
            </li>
            <li>
              <span>Risk Profile</span>
              <span>{item.commitment.risk}</span>
            </li>
            <li>
              <span>Refund Penalty</span>
              <span>{penaltyPercent}%</span>
            </li>
            <li>
              <span>Maturity</span>
              <span>{formatAbsoluteTime(item.commitment.maturity)}</span>
            </li>
            <li>
              <span>Compliance Score</span>
              <span>{item.commitment.complianceScore}/100</span>
            </li>
          </ul>
        </section>

        <section>
          <h3>Dispute Record</h3>
          <ul className="kv">
            <li>
              <span>Filed By</span>
              <code style={{ wordBreak: 'break-all', textAlign: 'right' }}>{disputedBy}</code>
            </li>
            <li>
              <span>Filed At</span>
              <span>
                {Number.isFinite(disputedSeconds) && disputedSeconds > 0
                  ? formatAbsoluteTime(disputedSeconds)
                  : 'Unknown'}
              </span>
            </li>
            {item.disputeEvent?.txHash && (
              <li>
                <span>Dispute Event Tx</span>
                <a
                  href={explorerTx(item.disputeEvent.txHash)}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  View event tx
                </a>
              </li>
            )}
          </ul>

          <div
            style={{
              marginTop: '12px',
              padding: '12px',
              background: 'var(--card)',
              border: '1px solid var(--line)',
              borderRadius: '10px',
            }}
          >
            <div className="muted small" style={{ marginBottom: '6px' }}>
              Submitted Reason (plain text)
            </div>
            <p
              data-testid="drawer-dispute-reason"
              style={{
                margin: 0,
                whiteSpace: 'pre-wrap',
                overflowWrap: 'anywhere',
              }}
            >
              {displayedReason || 'No reason text was recorded on-chain.'}
            </p>
            {truncated.truncated && (
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                style={{ marginTop: '8px' }}
                onClick={() => setExpanded((prev) => !prev)}
              >
                {expanded ? 'Show less' : 'Show full reason'}
              </button>
            )}
          </div>
        </section>

        <section style={{ marginTop: 'auto', paddingTop: '12px', borderTop: '1px solid var(--line)' }}>
          <h3>Resolve Dispute</h3>
          <p className="muted small">
            Releasing sends principal (plus accrued yield if matured) to the owner. Refunding
            applies the {penaltyPercent}% penalty to the fee recipient, forfeits yield, and returns
            the remaining principal to the owner.
          </p>
          <div className="row wrap" style={{ marginTop: '12px' }}>
            <button
              type="button"
              className="btn btn-primary"
              disabled={disabled}
              onClick={() => onResolveRequest(item, true)}
            >
              Release to owner
            </button>
            <button
              type="button"
              className="btn btn-danger"
              disabled={disabled}
              onClick={() => onResolveRequest(item, false)}
            >
              Refund with penalty
            </button>
          </div>
        </section>
      </aside>
    </div>
  );
}
