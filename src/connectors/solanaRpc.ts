/**
 * Solana RPC connector (read-only).
 * Uses only getAccountInfo with encoding jsonParsed and commitment finalized.
 */
import { UpstreamError } from "../errors.js";
import type { MintVerification } from "../types.js";

const SPL_TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const TOKEN_2022_PROGRAM = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";

export interface SolanaRpc {
  /** Verify the mint; throws UpstreamError when the mint is not an SPL mint account. */
  getMint(mint: string, signal?: AbortSignal): Promise<MintVerification>;
}

interface RpcAccountInfoResponse {
  jsonrpc?: string;
  result?: {
    context?: { slot?: number };
    value?: null | {
      owner?: string;
      data?: { program?: string; parsed?: { type?: string; info?: { decimals?: number } } };
    };
  };
  error?: { code?: number; message?: string };
}

export interface SolanaRpcOptions {
  url: string;
  /** Fetch function that tests can replace. */
  fetchImpl?: typeof fetch;
  /** Per-call timeout. When set, it is combined with the caller's signal. */
  signal?: AbortSignal;
  timeoutMs?: number;
}

export function explorerAccountUrl(address: string): string {
  return `https://explorer.solana.com/address/${address}`;
}

/**
 * Fetch mint data through getAccountInfo jsonParsed.
 * A null result from the RPC means the account is missing / the mint was not found.
 */
export async function fetchMint(
  mint: string,
  options: SolanaRpcOptions,
): Promise<MintVerification> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const body = {
    jsonrpc: "2.0",
    id: 1,
    method: "getAccountInfo",
    params: [mint, { encoding: "jsonParsed", commitment: "finalized" }],
  };

  let response: Response;
  try {
    response = await fetchImpl(options.url, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify(body),
      signal: options.signal,
    });
  } catch (err) {
    // An abort from the Limiter is reported as TIMEOUT, not as "unreachable".
    if (err instanceof Error && err.name === "AbortError") {
      throw new UpstreamError("TIMEOUT", "RPC Solana terlalu lama menjawab.", null, err);
    }
    throw new UpstreamError("RPC_UNREACHABLE", "The Solana RPC could not be reached.", null, err);
  }

  if (response.status === 429) {
    throw new UpstreamError("RPC_RATE_LIMITED", "RPC Solana membatasi permintaan.", 429);
  }
  if (!response.ok) {
    throw new UpstreamError("RPC_HTTP_ERROR", `RPC Solana membalas HTTP ${response.status}.`, response.status);
  }

  let payload: RpcAccountInfoResponse;
  try {
    payload = (await response.json()) as RpcAccountInfoResponse;
  } catch (err) {
    if (err instanceof Error && err.name === "AbortError") {
      throw new UpstreamError("TIMEOUT", "RPC Solana terlalu lama menjawab.", null, err);
    }
    throw new UpstreamError("RPC_BAD_JSON", "The RPC response is not JSON.", response.status, err);
  }
  if (payload.error) {
    throw new UpstreamError("RPC_ERROR", "RPC Solana mengembalikan error.", response.status);
  }

  const value = payload.result?.value;
  const slot = payload.result?.context?.slot;
  if (value === null || value === undefined) {
    throw new UpstreamError("RPC_ACCOUNT_NOT_FOUND", "Account not found.", null);
  }
  const parsed = value.data?.parsed;
  const owner = value.owner ?? "";

  if (parsed?.type !== "mint" || (owner !== SPL_TOKEN_PROGRAM && owner !== TOKEN_2022_PROGRAM)) {
    throw new UpstreamError("RPC_NOT_A_MINT", "The account is not an SPL Token / Token-2022 mint.", null);
  }

  return {
    mint,
    ownerProgram: owner,
    tokenProgram:
      owner === TOKEN_2022_PROGRAM
        ? "spl-token-2022"
        : owner === SPL_TOKEN_PROGRAM
          ? "spl-token"
          : "unknown",
    decimals: typeof parsed.info?.decimals === "number" ? parsed.info.decimals : null,
    slot: typeof slot === "number" ? slot : 0,
    commitment: "finalized",
    explorerUrl: explorerAccountUrl(mint),
    observedAtUtc: new Date().toISOString(),
  };
}
