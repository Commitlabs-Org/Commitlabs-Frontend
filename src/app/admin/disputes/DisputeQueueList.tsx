'use client';

import React from 'react';
import { formatAmount } from '@/lib/amount';
import { shortAddress } from '@/lib/format';
import { formatRelativeTime } from '@/lib/soroban/read';
import { DISPUTE_CATEGORY_LABELS, DisputeCategory } from '@/lib/soroban/dispute';
import {
  QUEUE_REASON_PREVIEW_LIMIT,
  truncateReason,
  type DisputedCommitmentItem,
} from './dispute-queue';

export interface DisputeQueueListProps {
  items: DisputedCommitmentItem[];
  selectedId: string | null;
  onSelect: (item: DisputedCommitmentItem) => void;
}

export function DisputeQueueList({ items, selectedId, onSelect }: DisputeQueueListProps) {
  if (items.length === 0) {
    return (
      <div className="card" role="status" data-testid="disputes-empty-state">
        <h2>No open disputes</h2>
        <p className="muted">
          There are currently no commitments with Disputed status waiting for operator resolution.
        </p>
      </div>
    );
  }

  return (
    <div className="card table-wrap">
      <table aria-label="Disputed commitments queue">
        <thead>
          <tr>
            <th>Commitment</th>
            <th>Owner</th>
            <th>Amount</th>
            <th>Category</th>
            <th>Reason</th>
            <th>Disputed</th>
            <th>Action</th>
          </tr>
        </thead>
        <tbody>
          {items.map((item) => {
            const rawReason = item.dispute?.reasonText || item.disputeEvent?.description || '';
            const preview = truncateReason(rawReason, QUEUE_REASON_PREVIEW_LIMIT, true);
            const category = item.dispute?.reasonCategory ?? DisputeCategory.Other;
            const categoryLabel =
              DISPUTE_CATEGORY_LABELS[category] ?? DISPUTE_CATEGORY_LABELS[DisputeCategory.Other];
            const disputedSeconds = item.dispute
              ? Math.floor(item.dispute.disputedAt.getTime() / 1000)
              : item.disputeEvent
                ? Math.floor(new Date(item.disputeEvent.at).getTime() / 1000)
                : 0;
            const isSelected = selectedId === item.commitmentId;

            return (
              <tr
                key={item.commitmentId}
                aria-selected={isSelected}
                style={isSelected ? { background: 'var(--bg2)' } : undefined}
              >
                <td>
                  <strong>#{item.commitmentId}</strong>{' '}
                  <span className="badge disputed">Disputed</span>
                </td>
                <td>
                  <code title={item.commitment.owner}>{shortAddress(item.commitment.owner)}</code>
                </td>
                <td>{formatAmount(item.commitment.amount)}</td>
                <td>
                  <span className="badge">{categoryLabel}</span>
                </td>
                <td style={{ maxWidth: '280px' }}>
                  <span
                    className="small"
                    style={{
                      display: 'inline-block',
                      maxWidth: '100%',
                      overflowWrap: 'anywhere',
                    }}
                  >
                    {preview.text || 'No reason provided.'}
                  </span>
                </td>
                <td className="muted small">
                  {Number.isFinite(disputedSeconds) && disputedSeconds > 0
                    ? formatRelativeTime(disputedSeconds)
                    : 'Unknown'}
                </td>
                <td>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() => onSelect(item)}
                  >
                    Review
                  </button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
