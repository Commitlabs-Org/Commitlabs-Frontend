import { fetchEscrowEvents, type DecodedEscrowEvent } from '@/lib/soroban/events';
import { getCommitment, type OnChainCommitment } from '@/lib/soroban/read';
import { getDispute, getOpenDisputes, type DisputeRecord } from '@/lib/soroban/escrow';

export const QUEUE_REASON_PREVIEW_LIMIT = 120;
export const DRAWER_REASON_PREVIEW_LIMIT = 400;

export interface DisputedCommitmentItem {
  commitmentId: string;
  commitment: OnChainCommitment;
  dispute: DisputeRecord | null;
  disputeEvent: DecodedEscrowEvent | null;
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
 * Builds the admin queue from the contract's open-dispute index, then hydrates
 * each unique commitment via `get_commitment` and `get_dispute`. Older
 * deployments fall back to `dispute` events. Commitments whose current
 * on-chain status is no longer `Disputed` are excluded.
 */
export async function loadDisputedCommitments(): Promise<DisputedCommitmentItem[]> {
  const entries = new Map<string, DecodedEscrowEvent | null>();
  let start = 0;
  const pageLimit = 100;
  let indexAvailable = true;

  while (indexAvailable) {
    const page = await getOpenDisputes(start, pageLimit);
    if (page === null) {
      indexAvailable = false;
      break;
    }
    for (const id of page) {
      if (/^\d+$/.test(id) && !entries.has(id)) {
        entries.set(id, null);
      }
    }
    if (page.length < pageLimit) break;
    start += page.length;
  }

  if (!indexAvailable) {
    const { events } = await fetchEscrowEvents({
      filters: { kind: 'dispute' },
    });
    entries.clear();

    for (const event of events) {
      const id = event.commitmentId?.trim();
      if (!id || !/^\d+$/.test(id)) continue;
      const existing = entries.get(id);
      if (!existing || event.ledger >= existing.ledger) {
        entries.set(id, event);
      }
    }
  }

  if (entries.size === 0) {
    return [];
  }

  const settled = await Promise.allSettled(
    Array.from(entries.entries()).map(async ([commitmentId, disputeEvent]) => {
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
    const timeA =
      a.dispute?.disputedAt.getTime() ??
      (a.disputeEvent ? new Date(a.disputeEvent.at).getTime() : 0);
    const timeB =
      b.dispute?.disputedAt.getTime() ??
      (b.disputeEvent ? new Date(b.disputeEvent.at).getTime() : 0);
    if (timeA !== timeB) return timeB - timeA;
    return (b.disputeEvent?.ledger ?? 0) - (a.disputeEvent?.ledger ?? 0);
  });

  return activeDisputes;
}
