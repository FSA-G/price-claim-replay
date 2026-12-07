/**
 * Shared types for the whole Price Claim Replay application.
 *
 * Every time sent to clients uses ISO-8601 UTC ("...Z").
 * Every price is in USD (number), quoted "per token".
 */
import type { WarningEntry } from "./lib/warnings.js";

/** SPL Token / Token-2022 mint address, base58. */
export type MintAddress = string;

/** Evidence status shown to the user. */
export type ClaimStatus =
  | "observed_multi_pool"
  | "observed_single_pool"
  | "not_observed_in_sample"
  | "limited_evidence";

/** Reason the sample is considered limited. */
export type LimitedReason =
  | "fewer_than_two_pools"
  | "upstream_failure"
  | "partial_pool_failure";

/** Result of mint verification through the Solana RPC. */
export interface MintVerification {
  mint: MintAddress;
  /** Program that owns the account. */
  ownerProgram: string;
  /** "spl-token" or "spl-token-2022". */
  tokenProgram: "spl-token" | "spl-token-2022" | "unknown";
  /** Mint decimals; null when unreadable. */
  decimals: number | null;
  /** Observation slot at the time the RPC was called. */
  slot: number;
  /** Commitment level used for the read. */
  commitment: "finalized";
  /** Public explorer URL. */
  explorerUrl: string;
  observedAtUtc: string;
}

/** Pool summary from the CoinGecko/GeckoTerminal pool list. */
export interface PoolCandidate {
  address: string;
  dex: string;
  name: string;
  createdAtUtc: string | null;
  /** USD reserve at fetch time; null when unavailable. */
  reserveUsd: number | null;
  /** Which token is base/quote in the pool according to the source. */
  baseToken: MintAddress | null;
  quoteToken: MintAddress | null;
  /** Position of the requested mint in the pool: "base" | "quote" | null when it does not match. */
  requestedMintSide: "base" | "quote" | null;
}

/** One five-minute OHLCV candle (USD per requested token). */
export interface OhlcvCandle {
  /** Interval start, Unix seconds (UTC). */
  timestampSec: number;
  open: number;
  high: number;
  low: number;
  close: number;
  /** USD volume; null when the source does not provide it. */
  volumeUsd: number | null;
}

/** Analysis result for one pool. */
export interface PoolResult {
  address: string;
  dex: string;
  name: string;
  poolUrl: string;
  /** "ok" when the pool can be judged, "insufficient_coverage" when candles < 3, "error" when fetching failed. */
  outcome: "ok" | "insufficient_coverage" | "error";
  candleCount: number;
  highestHighUsd: number | null;
  highestHighAtUtc: string | null;
  /** true when highestHighUsd >= thresholdUsd. */
  thresholdReached: boolean | null;
  /** Short reason code when outcome = "error"; never a vendor message. */
  errorCode: string | null;
  /** Candles inside the window (only when outcome = "ok"). */
  candles: OhlcvCandle[];
}

/** Data-source trail for every upstream call. */
export interface SourceRecord {
  name: "coingecko_pools" | "coingecko_ohlcv" | "solana_rpc" | "geckoterminal_pools" | "geckoterminal_ohlcv";
  url: string;
  status: number | null;
  ok: boolean;
  fetchedAtUtc: string;
  /** Short error code on failure; never the vendor response body. */
  errorCode: string | null;
}

/** Attribution required on every market-data output. */
export interface Attribution {
  text: string;
  url: string;
}

/** Successful GET /api/claims response. */
export interface ClaimsResponse {
  mint: MintAddress;
  startUtc: string;
  endUtc: string;
  thresholdUsd: number;
  status: ClaimStatus;
  limitedReason: LimitedReason | null;
  pools: PoolResult[];
  sources: SourceRecord[];
  observedAtUtc: string;
  rpcSlot: number;
  mintVerification: MintVerification;
  /** Stable warning code (see lib/warnings.ts); the UI maps it to English text. */
  warnings: WarningEntry[];
  attribution: Attribution;
  method: string;
}

/** Uniform JSON error shape. */
export interface ApiErrorBody {
  error: {
    code: string;
    message: string;
    /** Details of the failing fields for the VALIDATION_ERROR code. */

    details?: Record<string, string>;
    retryAfterSec?: number;
  };
}
