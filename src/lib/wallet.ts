import { getActiveConfig, friendbotAccountUrl } from './config';
import { fetchJson, type HttpErrorKind } from './http';
import { NETWORKS } from './network';
import { TxError } from './soroban/errors';
import { readRaw, writeRaw, removeRaw } from './storage';

const WALLET_REMEMBERED_KEY = 'commitlabs_wallet_remembered';

/** Persists the opt-in "remember me" flag. No address or secret is stored. */
export function rememberWallet(): void {
  writeRaw(WALLET_REMEMBERED_KEY, '1');
}

/** Clears the "remember me" flag. */
export function forgetWallet(): void {
  removeRaw(WALLET_REMEMBERED_KEY);
}

/** Returns true when the user previously opted in to silent reconnect. */
export function isWalletRemembered(): boolean {
  return readRaw(WALLET_REMEMBERED_KEY) === '1';
}

/**
 * Silently reads the current Freighter address without prompting the user.
 * Returns null when Freighter is unavailable or not already authorized.
 */
export async function getWalletAddressSilent(): Promise<string | null> {
  try {
    const f = await import('@stellar/freighter-api');
    const result = await f.getAddress();
    if (result.error || !result.address) return null;
    return result.address;
  } catch {
    return null;
  }
}

export type XlmBalanceResult =
  | { status: 'success'; balance: string }
  | { status: 'unfunded'; message: string; friendbotUrl: string }
  | { status: 'error'; message: string; kind: HttpErrorKind; canRetry: boolean };

export interface FetchXlmBalanceOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
  retries?: number;
}

export interface HorizonAccount {
  subentry_count?: number | string;
  num_sponsoring?: number | string;
  num_sponsored?: number | string;
  balances?: Array<{
    asset_type: string;
    balance: string;
    selling_liabilities?: string;
  }>;
}

/** Horizon's current base reserve; used when the ledger read is unavailable. */
export const BASE_RESERVE_FALLBACK_STROOPS = 5_000_000n;

/** Covers fees for the two Soroban transactions (create_commitment + fund_escrow). */
export const FEE_BUFFER_STROOPS = 2_000_000n;
export const XLM_FEE_BUFFER_STROOPS = FEE_BUFFER_STROOPS;

export type SpendableXlmResult =
  | {
      status: 'success';
      spendable: bigint;
      balance: string;
      baseReserveStroops: bigint;
      feeBufferStroops: bigint;
    }
  | { status: 'unfunded'; message: string; friendbotUrl: string }
  | { status: 'error'; message: string; kind: HttpErrorKind; canRetry: boolean };

const STROOPS_DECIMALS = 7;

/** Parses Horizon decimal strings and integer stroop fields without floats. */
function toStroops(value: string | number | bigint | null | undefined): bigint {
  if (typeof value === 'bigint') return value;
  if (typeof value === 'number') {
    return Number.isFinite(value) ? BigInt(Math.round(value)) : 0n;
  }
  if (typeof value !== 'string') return 0n;
  const text = value.trim();
  if (!/^\d+(\.\d+)?$/.test(text)) return 0n;
  const [whole, fraction = ''] = text.split('.');
  return BigInt(whole + fraction.padEnd(STROOPS_DECIMALS, '0').slice(0, STROOPS_DECIMALS));
}

/**
 * Native XLM the account can commit without dipping into reserves, liabilities
 * or the fee buffer for the create + fund transactions. Exact bigint stroops.
 */
export function spendableNative(
  account: HorizonAccount | null | undefined,
  baseReserveStroops: bigint,
  feeBufferStroops: bigint,
): bigint {
  const native = account?.balances?.find((b) => b.asset_type === 'native');
  const balance = toStroops(native?.balance);
  const sellingLiabilities = toStroops(native?.selling_liabilities);
  const subentries = toStroops(account?.subentry_count);
  const sponsoring = toStroops(account?.num_sponsoring);
  const sponsored = toStroops(account?.num_sponsored);
  const reserveSlots = 2n + subentries + sponsoring - sponsored;
  const reserve =
    (reserveSlots > 0n ? reserveSlots : 0n) * toStroops(baseReserveStroops);
  const spendable =
    balance - reserve - sellingLiabilities - toStroops(feeBufferStroops);
  return spendable > 0n ? spendable : 0n;
}

export async function fetchSpendableXlm(
  address: string,
  options?: FetchXlmBalanceOptions,
): Promise<SpendableXlmResult> {
  const horizonUrl = getActiveConfig().horizonUrl;
  const requestOptions = {
    signal: options?.signal,
    timeoutMs: options?.timeoutMs,
    retries: options?.retries,
  };

  const [accountResult, ledgerResult] = await Promise.all([
    fetchJson<HorizonAccount>(`${horizonUrl}/accounts/${address}`, requestOptions),
    fetchJson<{ _embedded?: { records?: Array<{ base_reserve_in_stroops?: number | string }> } }>(
      `${horizonUrl}/ledgers?order=desc&limit=1`,
      requestOptions,
    ),
  ]);

  if (!accountResult.ok) {
    if (accountResult.kind === 'http' && accountResult.status === 404) {
      return {
        status: 'unfunded',
        message: 'Account not funded on testnet',
        friendbotUrl: friendbotAccountUrl(address),
      };
    }
    const message =
      accountResult.kind === 'timeout'
        ? "Couldn't load balance: request timed out"
        : accountResult.kind === 'network'
          ? "Couldn't load balance: network error"
          : `Couldn't load balance (status ${accountResult.status})`;
    return { status: 'error', message, kind: accountResult.kind, canRetry: true };
  }

  const ledgerReserve = ledgerResult.ok
    ? toStroops(ledgerResult.data._embedded?.records?.[0]?.base_reserve_in_stroops)
    : 0n;
  const baseReserveStroops =
    ledgerReserve > 0n ? ledgerReserve : BASE_RESERVE_FALLBACK_STROOPS;
  const native = accountResult.data.balances?.find((b) => b.asset_type === 'native');

  return {
    status: 'success',
    spendable: spendableNative(accountResult.data, baseReserveStroops, FEE_BUFFER_STROOPS),
    balance: native?.balance ?? '0',
    baseReserveStroops,
    feeBufferStroops: FEE_BUFFER_STROOPS,
  };
}

export interface WalletState {
  status: 'idle' | 'connecting' | 'connected' | 'unavailable' | 'error';
  address: string | null;
  message: string | null;
  networkPassphrase?: string | null;
}

interface FreighterErrorLike {
  code?: number | string;
  message?: string;
  ext?: string[];
}

function errorText(error: unknown): string | undefined {
  if (typeof error === 'string') return error;
  if (typeof error === 'object' && error !== null) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === 'string') return message;
  }
  return undefined;
}

function isRejectedError(error: unknown): boolean {
  const code = typeof error === 'object' && error !== null ? (error as { code?: unknown }).code : undefined;
  if (code === 4001 || code === '4001') return true;
  return /reject|declin|denied|cancel/i.test(errorText(error) ?? '');
}

function toWalletTxError(error: unknown, fallbackMessage: string, fallbackHint: string): TxError {
  const details = errorText(error);
  if (isRejectedError(error)) {
    return new TxError('rejected', 'You declined the transaction in your wallet.', {
      hint: 'Approve the request in your wallet if you want to continue.',
      details,
    });
  }
  return new TxError('failed', fallbackMessage, { hint: fallbackHint, details });
}

/** Resolves the connected wallet address (requires prior Freighter authorization). */
export async function getWalletAddress(): Promise<string> {
  const f = await import('@stellar/freighter-api');
  const result = await f.getAddress();
  if (result.error) {
    throw toWalletTxError(
      result.error as FreighterErrorLike,
      'Freighter wallet is not connected.',
      'Connect your wallet, then try again.',
    );
  }
  if (!result.address) {
    throw new TxError('failed', 'Freighter wallet is not connected.', {
      hint: 'Connect your wallet, then try again.',
    });
  }
  return result.address;
}

/** Returns the network passphrase the wallet is currently configured for. */
export async function getWalletNetworkPassphrase(): Promise<string> {
  const f = await import('@stellar/freighter-api');
  const result = await f.getNetwork();
  if (result.error) {
    throw toWalletTxError(
      result.error as FreighterErrorLike,
      'Could not read the wallet network.',
      'Open Freighter, unlock your wallet and try again.',
    );
  }
  if (!result.networkPassphrase) {
    throw new TxError('failed', 'Could not read the wallet network.', {
      hint: 'Open Freighter, unlock your wallet and try again.',
    });
  }
  return result.networkPassphrase;
}

/** Signs a transaction XDR with Freighter for the given network passphrase. */
export async function signWithWallet(xdr: string, passphrase: string): Promise<string> {
  const f = await import('@stellar/freighter-api');
  const result = await f.signTransaction(xdr, { networkPassphrase: passphrase });
  if (result.error) {
    throw toWalletTxError(
      result.error as FreighterErrorLike,
      'The wallet could not sign the transaction.',
      'Open Freighter, unlock your wallet and try again.',
    );
  }
  if (!result.signedTxXdr) {
    throw new TxError('failed', 'The wallet did not return a signed transaction.', {
      hint: 'Open Freighter, unlock your wallet and try again.',
    });
  }
  return result.signedTxXdr;
}

/** Human-readable network label for a passphrase, falling back to the passphrase itself. */
export function walletNetworkLabel(passphrase: string | null | undefined): string | null {
  if (!passphrase) return null;
  return Object.values(NETWORKS).find((network) => network.passphrase === passphrase)?.label ?? passphrase;
}

/* Freighter is optional: any failure resolves to a readable fallback message. */
export async function connectFreighter(): Promise<WalletState> {
  try {
    const f = await import('@stellar/freighter-api');
    const access = await f.requestAccess();
    if (access.error) {
      if (isRejectedError(access.error)) {
        return { status: 'error', address: null, message: 'Wallet access was not granted.' };
      }
      const text = errorText(access.error) ?? '';
      if (/not (installed|detected|found)|extension|not available/i.test(text)) {
        return {
          status: 'unavailable',
          address: null,
          message: 'Freighter extension not detected. Install it from freighter.app to connect.',
        };
      }
      return {
        status: 'unavailable',
        address: null,
        message: 'Wallet could not be reached. You can keep using the app in demo mode.',
      };
    }
    if (!access.address) {
      return { status: 'error', address: null, message: 'Wallet access was not granted.' };
    }
    let networkPassphrase: string | null = null;
    try {
      const network = await f.getNetwork();
      if (!network.error && network.networkPassphrase) {
        networkPassphrase = network.networkPassphrase;
      }
    } catch {
      networkPassphrase = null;
    }
    return { status: 'connected', address: access.address, message: null, networkPassphrase };
  } catch {
    return {
      status: 'unavailable',
      address: null,
      message: 'Wallet could not be reached. You can keep using the app in demo mode.',
    };
  }
}

export async function fetchXlmBalance(
  address: string,
  options?: FetchXlmBalanceOptions,
): Promise<XlmBalanceResult> {
  const result = await fetchJson<{
    balances?: Array<{ asset_type: string; balance: string }>;
  }>(`${getActiveConfig().horizonUrl}/accounts/${address}`, {
    signal: options?.signal,
    timeoutMs: options?.timeoutMs,
    retries: options?.retries,
  });

  if (result.ok) {
    const native = result.data.balances?.find((b) => b.asset_type === 'native')?.balance ?? '0';
    return { status: 'success', balance: native };
  }

  if (result.kind === 'http' && result.status === 404) {
    return {
      status: 'unfunded',
      message: 'Account not funded on testnet',
      friendbotUrl: friendbotAccountUrl(address),
    };
  }

  const message =
    result.kind === 'timeout'
      ? "Couldn't load balance: request timed out"
      : result.kind === 'network'
        ? "Couldn't load balance: network error"
        : `Couldn't load balance (status ${result.status})`;

  return {
    status: 'error',
    message,
    kind: result.kind,
    canRetry: true,
  };
}

