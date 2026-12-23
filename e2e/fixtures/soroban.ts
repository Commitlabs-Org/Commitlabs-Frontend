import { expect, type Page } from '@playwright/test';
import {
  Address,
  nativeToScVal,
  SorobanDataBuilder,
  xdr,
} from '@stellar/stellar-sdk';
import { Buffer } from 'buffer';

export const OWNER = 'GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H';
export const CONTRACT_ID = 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM';
export const COMMITMENT_ID = '42';
const TOKEN_ID = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';
const TX_HASH_PREFIX = 'a'.repeat(62);
const ZERO_HASH = Buffer.alloc(32);

export interface MockedRpcCall {
  method: string;
  functionName?: string;
}

export interface SorobanMockOptions {
  paused?: boolean;
}

function structScVal(fields: Record<string, xdr.ScVal>): xdr.ScVal {
  return xdr.ScVal.scvMap(
    Object.entries(fields).map(
      ([key, val]) =>
        new xdr.ScMapEntry({
          key: xdr.ScVal.scvSymbol(key),
          val,
        }),
    ),
  );
}

function enumScVal(name: string): xdr.ScVal {
  return xdr.ScVal.scvVec([xdr.ScVal.scvSymbol(name)]);
}

function commitmentScVal(): xdr.ScVal {
  const nowSeconds = BigInt(Math.floor(Date.now() / 1000));
  const createdAt = nowSeconds - 60n * 86_400n;
  return structScVal({
    accrued_yield: nativeToScVal(50_000_000n, { type: 'i128' }),
    amount: nativeToScVal(10_000_000_000n, { type: 'i128' }),
    asset: new Address(TOKEN_ID).toScVal(),
    compliance_score: nativeToScVal(96, { type: 'u32' }),
    created_at: nativeToScVal(createdAt, { type: 'u64' }),
    id: nativeToScVal(BigInt(COMMITMENT_ID), { type: 'u64' }),
    maturity: nativeToScVal(nowSeconds - 86_400n, { type: 'u64' }),
    metadata: xdr.ScVal.scvMap([]),
    owner: new Address(OWNER).toScVal(),
    penalty_bps: nativeToScVal(500, { type: 'u32' }),
    risk: enumScVal('Balanced'),
    status: enumScVal('Funded'),
  });
}

function attestationScVal(): xdr.ScVal {
  return structScVal({
    attestor: new Address(OWNER).toScVal(),
    compliance_score: nativeToScVal(96, { type: 'u32' }),
    timestamp: nativeToScVal(BigInt(Math.floor(Date.now() / 1000)) - 3_600n, { type: 'u64' }),
  });
}

function settlementScVal(): xdr.ScVal {
  return structScVal({
    final_status: enumScVal('Released'),
    settlement_amount: nativeToScVal(10_050_000_000n, { type: 'i128' }),
  });
}

function okResultScVal(value?: xdr.ScVal): xdr.ScVal {
  return xdr.ScVal.scvVec([xdr.ScVal.scvSymbol('Ok'), ...(value ? [value] : [])]);
}

function resultScVal(method: string, ownerPage: number, paused: boolean): xdr.ScVal {
  switch (method) {
    case 'is_paused':
      return nativeToScVal(paused, { type: 'bool' });
    case 'get_yield_pool_balance':
      return nativeToScVal(10_000_000_000n, { type: 'i128' });
    case 'get_user_commitment_ids_page':
      return xdr.ScVal.scvVec(
        ownerPage === 0 ? [nativeToScVal(BigInt(COMMITMENT_ID), { type: 'u64' })] : [],
      );
    case 'get_commitment':
      return commitmentScVal();
    case 'get_attestations':
      return xdr.ScVal.scvVec([attestationScVal()]);
    case 'get_dispute':
      return xdr.ScVal.scvVec([]);
    case 'create_commitment':
      return okResultScVal(nativeToScVal(BigInt(COMMITMENT_ID), { type: 'u64' }));
    case 'fund_escrow':
      return okResultScVal();
    case 'settle_commitment':
      return okResultScVal(settlementScVal());
    default:
      return xdr.ScVal.scvVoid();
  }
}

function functionNameFromXdr(transactionXdr: string): string {
  const envelope = xdr.TransactionEnvelope.fromXDR(transactionXdr, 'base64');
  const hostFunction = envelope
    .v1()
    .tx()
    .operations()[0]
    ?.body()
    .invokeHostFunctionOp()
    .hostFunction();
  return hostFunction.invokeContract().functionName().toString();
}

function transactionMeta(returnValue: xdr.ScVal): string {
  const sorobanMeta = new xdr.SorobanTransactionMeta({
    ext: xdr.SorobanTransactionMetaExt.v0(),
    events: [],
    returnValue,
    diagnosticEvents: [],
  });
  const meta = xdr.TransactionMeta.v3(
    new xdr.TransactionMetaV3({
      ext: xdr.TransactionMetaV3Ext.v0(),
      txChanges: [],
      operations: [new xdr.OperationMeta({ changes: [] })],
      sorobanMeta,
    }),
  );
  return meta.toXDR('base64');
}

function transactionResult(): string {
  return new xdr.TransactionResult({
    feeCharged: xdr.Int64.fromString('100'),
    result: xdr.TransactionResultResult.txSuccess([]),
  }).toXDR('base64');
}

function latestLedgerXdr(): { headerXdr: string; metadataXdr: string } {
  const header = new xdr.LedgerHeader({
    ledgerVersion: 22,
    previousLedgerHash: ZERO_HASH,
    scpValue: new xdr.StellarValue({
      txSetHash: ZERO_HASH,
      closeTime: new xdr.Uint64('1'),
      upgrades: [],
      ext: xdr.StellarValueExt.v0(),
    }),
    txSetResultHash: ZERO_HASH,
    bucketListHash: ZERO_HASH,
    ledgerSeq: 10_000,
    totalCoins: xdr.Int64.fromString('0'),
    feePool: xdr.Int64.fromString('0'),
    inflationSeq: 0,
    idPool: new xdr.Uint64('0'),
    baseFee: 100,
    baseReserve: 5_000_000,
    maxTxSetSize: 1_000,
    skipList: [ZERO_HASH, ZERO_HASH, ZERO_HASH, ZERO_HASH],
    ext: xdr.LedgerHeaderExt.v0(),
  });
  const ledgerHeader = new xdr.LedgerHeaderHistoryEntry({
    hash: ZERO_HASH,
    header,
    ext: xdr.LedgerHeaderHistoryEntryExt.v0(),
  });
  const metadata = xdr.LedgerCloseMeta.v0(
    new xdr.LedgerCloseMetaV0({
      ledgerHeader,
      txSet: new xdr.TransactionSet({
        previousLedgerHash: ZERO_HASH,
        txs: [],
      }),
      txProcessing: [],
      upgradesProcessing: [],
      scpInfo: [],
    }),
  );
  return {
    headerXdr: header.toXDR('base64'),
    metadataXdr: metadata.toXDR('base64'),
  };
}

export async function installSorobanMocks(
  page: Page,
  options: SorobanMockOptions = {},
): Promise<MockedRpcCall[]> {
  const calls: MockedRpcCall[] = [];
  const submitted = new Map<string, { method: string; transactionXdr: string }>();
  const sentHashes: string[] = [];
  let ownerPage = 0;
  const paused = options.paused ?? false;
  const txData = new SorobanDataBuilder().build().toXDR('base64');
  const latestLedger = latestLedgerXdr();

  await page.addInitScript(
    ({ owner }) => {
      Object.defineProperty(window, 'freighter', { configurable: true, value: true });
      window.addEventListener('message', (event) => {
        const request = event.data as {
          source?: string;
          messageId?: number;
          type?: string;
          transactionXdr?: string;
        };
        if (event.source !== window || request.source !== 'FREIGHTER_EXTERNAL_MSG_REQUEST') {
          return;
        }

        const response = {
          source: 'FREIGHTER_EXTERNAL_MSG_RESPONSE',
          messagedId: request.messageId,
          ...(request.type === 'REQUEST_ACCESS' ? { publicKey: owner } : {}),
          ...(request.type === 'SUBMIT_TRANSACTION'
            ? { signedTransaction: request.transactionXdr }
            : {}),
        };
        window.postMessage(response, window.location.origin);
      });
    },
    { owner: OWNER },
  );

  await page.route('https://soroban-testnet.stellar.org/**', async (route) => {
    const request = route.request().postDataJSON() as {
      id?: number;
      method: string;
      params?: Record<string, unknown>;
    };
    const params = request.params ?? {};
    let response: Record<string, unknown>;
    let functionName: string | undefined;

    switch (request.method) {
      case 'getAccount':
        response = {
          accountId: OWNER,
          sequenceNumber: '100',
          sequenceLedger: 1,
          sequenceTime: '0',
        };
        break;
      case 'getLatestLedger':
        response = {
          id: 'mock-ledger',
          sequence: 10_000,
          protocolVersion: '22',
          closeTime: String(Math.floor(Date.now() / 1000)),
          ...latestLedger,
        };
        break;
      case 'getEvents':
        response = {
          latestLedger: 10_000,
          oldestLedger: 1,
          latestLedgerCloseTime: String(Math.floor(Date.now() / 1000)),
          oldestLedgerCloseTime: '0',
          events: [],
          cursor: '',
        };
        break;
      case 'simulateTransaction': {
        const transactionXdr = String(params.transaction ?? '');
        functionName = functionNameFromXdr(transactionXdr);
        calls.push({ method: request.method, functionName });
        if (functionName === 'get_user_commitment_ids_page') {
          const currentPage = ownerPage;
          ownerPage += 1;
          response = {
            latestLedger: 10_000,
            minResourceFee: '100',
            transactionData: txData,
            results: [{ xdr: resultScVal(functionName, currentPage, paused).toXDR('base64') }],
          };
        } else {
          response = {
            latestLedger: 10_000,
            minResourceFee: '100',
            transactionData: txData,
            results: [{ xdr: resultScVal(functionName, ownerPage, paused).toXDR('base64') }],
          };
        }
        break;
      }
      case 'sendTransaction': {
        const transactionXdr = String(params.transaction ?? '');
        functionName = functionNameFromXdr(transactionXdr);
        const hash = `${TX_HASH_PREFIX}${(sentHashes.length + 1).toString().padStart(2, '0')}`;
        sentHashes.push(hash);
        submitted.set(hash, { method: functionName, transactionXdr });
        calls.push({ method: request.method, functionName });
        response = { hash, status: 'PENDING' };
        break;
      }
      case 'getTransaction': {
        const hash = String(params.hash ?? '');
        const transaction = submitted.get(hash);
        const returnValue = resultScVal(transaction?.method ?? '', ownerPage, paused);
        calls.push({ method: request.method, functionName: transaction?.method });
        response = {
          status: 'SUCCESS',
          txHash: hash,
          latestLedger: 10_000,
          latestLedgerCloseTime: Math.floor(Date.now() / 1000),
          oldestLedger: 1,
          oldestLedgerCloseTime: 0,
          ledger: 10_000,
          createdAt: Math.floor(Date.now() / 1000),
          applicationOrder: sentHashes.indexOf(hash) + 1,
          feeBump: false,
          envelopeXdr: transaction?.transactionXdr,
          resultXdr: transactionResult(),
          resultMetaXdr: transactionMeta(returnValue),
          events: { contractEventsXdr: [], transactionEventsXdr: [] },
        };
        break;
      }
      default:
        calls.push({ method: request.method });
        response = {};
    }

    if (request.method !== 'simulateTransaction' && request.method !== 'sendTransaction' &&
        request.method !== 'getTransaction') {
      calls.push({ method: request.method, functionName });
    }
    await route.fulfill({
      json: { jsonrpc: '2.0', id: request.id ?? 1, result: response },
    });
  });

  await page.route('https://horizon-testnet.stellar.org/accounts/**', async (route) => {
    await route.fulfill({
      json: {
        balances: [{ asset_type: 'native', balance: '1000.0000000' }],
      },
    });
  });

  return calls;
}

export async function expectWriteOrdering(
  calls: MockedRpcCall[],
  method: string,
): Promise<void> {
  const simulation = calls.findIndex(
    (call) => call.method === 'simulateTransaction' && call.functionName === method,
  );
  const send = calls.findIndex(
    (call) => call.method === 'sendTransaction' && call.functionName === method,
  );
  expect(simulation, `${method} simulation was recorded`).toBeGreaterThanOrEqual(0);
  expect(send, `${method} submission was recorded`).toBeGreaterThan(simulation);
}

