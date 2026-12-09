import { fetchEscrowEvents, type DecodedEscrowEvent } from '@/lib/soroban/events';
import { getCommitment, type OnChainCommitment } from '@/lib/soroban/read';
import { getDispute, type DisputeRecord } from '@/lib/soroban/escrow';

export const QUEUE_REASON_PREVIEW_LIMIT = 120;
export const DRAWER_REASON_PREVIEW_LIMIT = 400;

export interface DisputedCommitmentItem {
  commitmentId: string;
  commitment: OnChainCommitment;
  dispute: DisputeRecord | null;
  disputeEvent: DecodedEscrowEvent;
}

export interface TruncatedReason {
  text: string;
  truncated: boolean;
}

/**
 * Safely truncates untrusted dispute reason text to a bounded number of
 * Unicode code points without splitting surrogate pairs. Never interprets HTML.
 */
export function truncateReason(
  reason: string,
  maxLength = QUEUE_REASON_PREVIEW_LIMIT,
  collapseWhitespace = true,
): TruncatedReason {
  const raw = String(reason ?? '');
  const normalized = collapseWhitespace ? raw.replace(/\s+/g, ' ').trim() : raw.trim();
  if (!normalized) {
    return { text: '', truncated: false };
  }
  const limit = Math.max(1, Math.floor(maxLength));
  const chars = Array.from(normalized);
  if (chars.length <= limit) {
    return { text: normalized, truncated: false };
  }
  return {
    text: `${chars.slice(0, limit).join('').trimEnd()}…`,
    truncated: true,
  };
}

/**
 * Builds the admin queue of currently disputed commitments by reading `dispute`
 * events and hydrating each unique commitment via `get_commitment` and
 * `get_dispute`. Commitments whose current on-chain status is no longer
 * `Disputed` (e.g. already `Released` or `Refunded`) are excluded.
 */
export async function loadDisputedCommitments(): Promise<DisputedCommitmentItem[]> {
  const { events } = await fetchEscrowEvents({
    filters: { kind: 'dispute' },
  });

  // Deduplicate by commitmentId, keeping the most recent dispute event per commitment.
  const latestEventById = new Map<string, DecodedEscrowEvent>();
  for (const event of events) {
    const id = event.commitmentId?.trim();
    if (!id || !/^\d+$/.test(id)) continue;
    const existing = latestEventById.get(id);
    if (!existing || event.ledger >= existing.ledger) {
      latestEventById.set(id, event);
    }
  }

  if (latestEventById.size === 0) {
    return [];
  }

  const settled = await Promise.allSettled(
    Array.from(latestEventById.entries()).map(async ([commitmentId, disputeEvent]) => {
      const [commitment, dispute] = await Promise.all([
        getCommitment(commitmentId),
        getDispute(commitmentId).catch(() => null),
      ]);
      return {
        commitmentId,
        commitment,
        dispute,
        disputeEvent,
      } satisfies DisputedCommitmentItem;
    }),
  );

  const activeDisputes: DisputedCommitmentItem[] = [];
  for (const entry of settled) {
    if (entry.status !== 'fulfilled') continue;
    if (entry.value.commitment.status !== 'Disputed') continue;
    activeDisputes.push(entry.value);
  }

  // Sort newest disputes first.
  activeDisputes.sort((a, b) => {
    const timeA = a.dispute?.disputedAt.getTime() ?? 0;
    const timeB = b.dispute?.disputedAt.getTime() ?? 0;
    if (timeA !== timeB) return timeB - timeA;
    return b.disputeEvent.ledger - a.disputeEvent.ledger;
  });

  return activeDisputes;
}
