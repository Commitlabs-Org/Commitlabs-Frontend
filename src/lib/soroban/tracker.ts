import { isNetworkId, type NetworkId } from '@/lib/network';
import { notifyStorage, readRaw, writeRaw } from '@/lib/storage';

export const TX_TRACKER_STORAGE_KEY = 'commitlabs.tx-tracker.v1';
export const TX_SETTLED_EVENT = 'commitlabs:tx-settled';

const STORAGE_VERSION = 1;
const MAX_AGE_MS = 24 * 60 * 60 * 1000;

export type TrackedTransactionStatus = 'PENDING' | 'SUCCESS' | 'FAILED';

export interface TrackedTransaction {
  hash: string;
  method: string;
  commitmentId: string | null;
  network: NetworkId;
  submittedAt: number;
  status: TrackedTransactionStatus;
  error?: string;
}

interface TrackerEnvelope {
  version: typeof STORAGE_VERSION;
  entries: TrackedTransaction[];
}

function isTrackedTransaction(value: unknown): value is TrackedTransaction {
  if (typeof value !== 'object' || value === null) return false;
  const entry = value as Record<string, unknown>;
  return (
    typeof entry.hash === 'string' &&
    entry.hash.length > 0 &&
    typeof entry.method === 'string' &&
    entry.method.length > 0 &&
    (typeof entry.commitmentId === 'string' || entry.commitmentId === null) &&
    isNetworkId(entry.network) &&
    typeof entry.submittedAt === 'number' &&
    Number.isFinite(entry.submittedAt) &&
    (entry.status === 'PENDING' || entry.status === 'SUCCESS' || entry.status === 'FAILED') &&
    (entry.error === undefined || typeof entry.error === 'string')
  );
}

function readEntries(now = Date.now()): TrackedTransaction[] {
  const raw = readRaw(TX_TRACKER_STORAGE_KEY);
  if (!raw) return [];

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }

  if (
    typeof parsed !== 'object' ||
    parsed === null ||
    !('version' in parsed) ||
    parsed.version !== STORAGE_VERSION ||
    !('entries' in parsed) ||
    !Array.isArray(parsed.entries)
  ) {
    return [];
  }

  const valid = parsed.entries.filter(isTrackedTransaction);
  const entries = valid.filter(
    (entry) => entry.submittedAt <= now && now - entry.submittedAt <= MAX_AGE_MS,
  );
  if (entries.length !== parsed.entries.length) {
    persistEntries(entries);
  }
  return entries;
}

function persistEntries(entries: TrackedTransaction[]): void {
  const envelope: TrackerEnvelope = { version: STORAGE_VERSION, entries };
  if (writeRaw(TX_TRACKER_STORAGE_KEY, JSON.stringify(envelope))) {
    notifyStorage(TX_TRACKER_STORAGE_KEY);
  }
}

export function trackSubmitted(
  transaction: Pick<TrackedTransaction, 'hash' | 'method' | 'commitmentId' | 'network'>,
): void {
  if (
    !transaction.hash ||
    !transaction.method ||
    (transaction.commitmentId !== null && typeof transaction.commitmentId !== 'string') ||
    !isNetworkId(transaction.network)
  ) {
    throw new Error('Cannot track a transaction with invalid metadata.');
  }

  const entries = readEntries();
  const existing = entries.find((entry) => entry.hash === transaction.hash);
  const updated: TrackedTransaction = {
    ...existing,
    ...transaction,
    submittedAt: existing?.submittedAt ?? Date.now(),
    status: existing?.status ?? 'PENDING',
  };
  persistEntries([...entries.filter((entry) => entry.hash !== transaction.hash), updated]);
}

export function markSettled(
  hash: string,
  status: Exclude<TrackedTransactionStatus, 'PENDING'>,
  error?: string,
): void {
  const entries = readEntries();
  if (!entries.some((entry) => entry.hash === hash)) return;
  persistEntries(
    entries.map((entry) =>
      entry.hash === hash
        ? { ...entry, status, ...(error ? { error } : { error: undefined }) }
        : entry,
    ),
  );
}

export function listPending(network?: NetworkId): TrackedTransaction[] {
  return readEntries().filter(
    (entry) => entry.status === 'PENDING' && (network === undefined || entry.network === network),
  );
}
