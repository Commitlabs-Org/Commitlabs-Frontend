import { describe, it, expect } from 'vitest';
import {
  activityCsvFilename,
  CSV_COLUMNS,
  eventsToCsv,
  toCsvRow,
} from '../csv';

const baseEvent = {
  ledger: 1000,
  at: '2026-03-01T10:00:00Z',
  kind: 'release',
  commitmentId: '101',
  owner: 'GABCD1234567890ABCDEFGHIJKLMNOPQRST',
  amount: '500',
  txHash: '0xhash1',
  description: 'paid out',
};

describe('toCsvRow', () => {
  it('quotes commas and newlines', () => {
    const row = toCsvRow(['a,b', 'line1\nline2', 'line1\r\nline2', 'say "hi"', 'plain']);

    expect(row).toBe('"a,b","line1\nline2","line1\r\nline2","say ""hi""",plain');
  });

  it('neutralises =HYPERLINK cells', () => {
    const row = toCsvRow(['=HYPERLINK("http://example.com","click")']);

    expect(row).toBe('"\'=HYPERLINK(""http://example.com"",""click"")"');
  });

  it('prefixes cells beginning with = + - @ with a single quote', () => {
    expect(toCsvRow(['=1+1', '+cmd', '-2+3', '@SUM(A1)'])).toBe(
      "'=1+1,'+cmd,'-2+3,'@SUM(A1)"
    );
  });

  it('keeps bigint amount digits', () => {
    const huge = 123456789012345678901234567890n;

    expect(toCsvRow([huge])).toBe('123456789012345678901234567890');
    expect(toCsvRow([huge])).not.toContain('e+');
  });

  it('writes null and undefined cells as empty strings', () => {
    expect(toCsvRow([null, undefined, 0, ''])).toBe(',,0,');
  });
});

describe('eventsToCsv', () => {
  it('writes the required header row in order', () => {
    expect(CSV_COLUMNS).toEqual([
      'ledger',
      'at',
      'kind',
      'commitment_id',
      'owner',
      'amount',
      'tx_hash',
      'description',
    ]);

    const csv = eventsToCsv([]);
    expect(csv).toBe('ledger,at,kind,commitment_id,owner,amount,tx_hash,description\r\n');
  });

  it('serialises event fields and leaves missing ones empty', () => {
    const csv = eventsToCsv([
      baseEvent,
      {
        ledger: 1005,
        at: '2026-03-01T10:05:00Z',
        kind: 'pause',
      },
    ]);

    const lines = csv.split('\r\n');
    expect(lines[0]).toBe('ledger,at,kind,commitment_id,owner,amount,tx_hash,description');
    expect(lines[1]).toBe(
      '1000,2026-03-01T10:00:00Z,release,101,GABCD1234567890ABCDEFGHIJKLMNOPQRST,500,0xhash1,paid out'
    );
    expect(lines[2]).toBe('1005,2026-03-01T10:05:00Z,pause,,,,,');
    expect(csv.endsWith('\r\n')).toBe(true);
  });

  it('quotes untrusted description strings and neutralises formula cells', () => {
    const csv = eventsToCsv([
      {
        ...baseEvent,
        description: '=HYPERLINK("http://example.com","click")',
      },
    ]);

    expect(csv).toContain(
      '"\'=HYPERLINK(""http://example.com"",""click"")"'
    );
  });

  it('keeps bigint amount digits as exact stroops strings', () => {
    const amount = '123456789012345678901234567890';
    const csv = eventsToCsv([{ ...baseEvent, amount }]);

    expect(csv).toContain(amount);
    expect(csv).not.toContain('1.2345678901234568e+29');
  });
});

describe('activityCsvFilename', () => {
  it('includes the network and zero-padded date', () => {
    expect(activityCsvFilename('testnet', new Date(2026, 2, 1))).toBe(
      'commitlabs-activity-testnet-2026-03-01.csv'
    );
    expect(activityCsvFilename('mainnet', new Date(2026, 11, 28))).toBe(
      'commitlabs-activity-mainnet-2026-12-28.csv'
    );
  });
});
