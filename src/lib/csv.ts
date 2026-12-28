/**
 * CSV export helpers for the activity feed.
 *
 * Deliberately dependency-free (no React/DOM/SDK imports) so the serialisation
 * logic stays pure and easy to unit-test. Fields coming from the chain are
 * untrusted, so every cell is quoted per RFC 4180 and guarded against
 * spreadsheet formula injection.
 */

/** Column order for the activity feed export. */
export const CSV_COLUMNS = [
  'ledger',
  'at',
  'kind',
  'commitment_id',
  'owner',
  'amount',
  'tx_hash',
  'description',
] as const;

export type CsvCell = string | number | bigint | null | undefined;

/** Minimal shape of a decoded escrow event needed for export. */
export interface CsvEvent {
  ledger: number | string;
  at: string;
  kind: string;
  commitmentId?: string;
  owner?: string;
  amount?: string;
  txHash?: string;
  description?: string;
}

/** Characters that make spreadsheet apps evaluate a cell as a formula. */
const FORMULA_PREFIX = /^[=+\-@]/;

const NEEDS_QUOTING = /[",\r\n]/;

function normalizeCell(cell: CsvCell): string {
  if (cell === null || cell === undefined) return '';

  let text: string;
  if (typeof cell === 'bigint') {
    // bigint.toString() is exact; amounts must never pass through Number.
    text = cell.toString();
  } else if (typeof cell === 'number') {
    text = Number.isFinite(cell) ? String(cell) : '';
  } else {
    text = cell;
  }

  // Prefix formula-looking text with a single quote so spreadsheets render it
  // as plain text instead of evaluating it.
  if (FORMULA_PREFIX.test(text)) {
    text = `'${text}`;
  }

  return text;
}

/** Serialises one CSV row (RFC 4180 quoting + formula-injection guard). */
export function toCsvRow(cells: readonly CsvCell[]): string {
  return cells
    .map((cell) => {
      const text = normalizeCell(cell);
      return NEEDS_QUOTING.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
    })
    .join(',');
}

/** Serialises the loaded activity events to RFC 4180 CSV text. */
export function eventsToCsv(events: readonly CsvEvent[]): string {
  const lines = [toCsvRow(CSV_COLUMNS)];

  for (const ev of events) {
    lines.push(
      toCsvRow([
        ev.ledger,
        ev.at,
        ev.kind,
        ev.commitmentId ?? '',
        ev.owner ?? '',
        ev.amount ?? '',
        ev.txHash ?? '',
        ev.description ?? '',
      ])
    );
  }

  return `${lines.join('\r\n')}\r\n`;
}

/**
 * Builds the download name: `commitlabs-activity-<network>-<yyyy-mm-dd>.csv`.
 */
export function activityCsvFilename(network: string, date: Date = new Date()): string {
  const year = String(date.getFullYear()).padStart(4, '0');
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `commitlabs-activity-${network}-${year}-${month}-${day}.csv`;
}
