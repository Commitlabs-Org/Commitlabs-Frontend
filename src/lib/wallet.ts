import { getActiveConfig, friendbotAccountUrl } from './config';
import { fetchJson, type HttpErrorKind } from './http';
import { NETWORKS } from './network';
import { TxError } from './soroban/errors';

export type XlmBalanceResult =
  | { status: 'success'; balance: string }
  | { status: 'unfunded'; message: string; friendbotUrl: string }
  | { status: 'error'; message: string; kind: HttpErrorKind; canRetry: boolean };

export interface FetchXlmBalanceOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
  retries?: number;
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

