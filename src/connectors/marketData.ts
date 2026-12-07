/**
 * Market-data connector (pools + OHLCV) for a Solana mint.
 *
 * Two implementations share the same interface:
 * - CoinGecko Pro/Demo: /onchain/... endpoints (key required).
 * - Public GeckoTerminal: api.geckoterminal.com/api/v2/... (no key).
 *
 * The OHLCV format is identical on both sources: an array
 * [timestamp_sec, open, high, low, close, volume] in USD per
 * requested token (token={mint}), with aggregate=5 minutes.
 */
import { UpstreamError } from "../errors.js";
import { cleanText, isPoolAddress } from "../lib/sanitize.js";
import type { OhlcvCandle, PoolCandidate, SourceRecord } from "../types.js";

export const OHLCV_AGGREGATE_MINUTES = 5;
export const OHLCV_LIMIT = 24;
/** Number of pools mapped per response; the rest are dropped (finding #5). */
export const MAX_MAPPED_POOLS = 20;

export interface PoolFetchResult {
  pools: PoolCandidate[];
  source: SourceRecord;
}

export interface OhlcvFetchResult {
  candles: OhlcvCandle[];
  source: SourceRecord;
}

export interface MarketDataProvider {
  readonly name: "coingecko" | "geckoterminal";
  /** First page of the token's pool list. */
  fetchPools(mint: string, signal?: AbortSignal): Promise<PoolFetchResult>;
  /**
   * Five-minute USD candles for the requested mint in one pool.
   * beforeTimestampSec = window end - 1 (inclusive in the API).
   */
  fetchOhlcv(
    pool: string,
    mint: string,
    beforeTimestampSec: number,
    signal?: AbortSignal,
  ): Promise<OhlcvFetchResult>;
}

/** Parse one OHLCV row into a candle; null when invalid. */
export function parseOhlcvRow(row: unknown): OhlcvCandle | null {
  if (!Array.isArray(row) || row.length < 5) return null;
  const [ts, o, h, l, c, v] = row as unknown[];
  const nums = [ts, o, h, l, c].map((x) => (typeof x === "number" ? x : Number(x)));
  if (nums.some((n) => !Number.isFinite(n))) return null;
  const [timestampSec, open, high, low, close] = nums as [number, number, number, number, number];
  if (timestampSec <= 0 || high < low) return null;
  const volumeUsd = typeof v === "number" && Number.isFinite(v) ? v : v === null || v === undefined ? null : Number(v);
  return {
    timestampSec: Math.trunc(timestampSec),
    open,
    high,
    low,
    close,
    volumeUsd: volumeUsd !== null && Number.isFinite(volumeUsd) ? volumeUsd : null,
  };
}

/** Sort candles ascending by time, dropping duplicate timestamps. */
export function normalizeCandles(candles: OhlcvCandle[]): OhlcvCandle[] {
  const byTs = new Map<number, OhlcvCandle>();
  for (const candle of candles) byTs.set(candle.timestampSec, candle);
  return [...byTs.values()].sort((a, b) => a.timestampSec - b.timestampSec);
}

/** Extract the token id from a relationship ("solana_<mint>"). */
function relationMint(rel: { data?: { id?: string } } | undefined): string | null {
  const id = rel?.data?.id;
  if (typeof id !== "string") return null;
  const idx = id.indexOf("_");
  return idx >= 0 ? id.slice(idx + 1) : id;
}

export function toNumberOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : null;
}

export function toIsoOrNull(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

function nowIso(): string {
  return new Date().toISOString();
}

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch (err) {
    throw new UpstreamError("BAD_JSON", "The source response is not JSON.", response.status, err);
  }
}

function statusToErrorCode(status: number): string {
  if (status === 401 || status === 403) return "UNAUTHORIZED";
  if (status === 404) return "NOT_FOUND";
  if (status === 429) return "RATE_LIMITED";
  if (status >= 500) return "UPSTREAM_5XX";
  return "HTTP_ERROR";
}

interface RawPoolAttributes {
  address?: string;
  name?: string;
  pool_created_at?: string;
  reserve_in_usd?: string | number | null;
}

interface RawPool {
  id?: string;
  attributes?: RawPoolAttributes;
  relationships?: {
    base_token?: { data?: { id?: string } };
    quote_token?: { data?: { id?: string } };
    dex?: { data?: { id?: string } };
  };
}

function mapPool(raw: RawPool, mint: string): PoolCandidate | null {
  const address = raw.attributes?.address;
  // The pool address is used in API paths and links; it must be base58 (finding #5).
  if (!isPoolAddress(address)) return null;
  const base = relationMint(raw.relationships?.base_token);
  const quote = relationMint(raw.relationships?.quote_token);
  const requestedMintSide = base === mint ? "base" : quote === mint ? "quote" : null;
  // A pool without a clear token relationship cannot confirm the mint side.
  if (base === null || quote === null) return null;
  return {
    address,
    dex: cleanText(raw.relationships?.dex?.data?.id, 32, "unknown"),
    name: cleanText(raw.attributes?.name, 64, address),
    createdAtUtc: toIsoOrNull(raw.attributes?.pool_created_at),
    reserveUsd: toNumberOrNull(raw.attributes?.reserve_in_usd),
    baseToken: base,
    quoteToken: quote,
    requestedMintSide,
  };
}

/** Build the CoinGecko Pro/Demo provider. */
export function createCoinGeckoProvider(options: {
  apiKey: string;
  keyType: "pro" | "demo";
  fetchImpl?: typeof fetch;
}): MarketDataProvider {
  const fetchImpl = options.fetchImpl ?? fetch;
  const base =
    options.keyType === "pro"
      ? "https://pro-api.coingecko.com/api/v3"
      : "https://api.coingecko.com/api/v3";
  const headerName = options.keyType === "pro" ? "x-cg-pro-api-key" : "x-cg-demo-api-key";

  async function call(url: string, signal: AbortSignal | undefined): Promise<Response> {
    if (!options.apiKey) {
      throw new UpstreamError("MISSING_API_KEY", "COINGECKO_API_KEY belum diisi.");
    }
    try {
      return await fetchImpl(url, {
        headers: { accept: "application/json", [headerName]: options.apiKey },
        signal,
      });
    } catch (err) {
      throw new UpstreamError("UNREACHABLE", "CoinGecko could not be reached.", null, err);
    }
  }

  return {
    name: "coingecko",
    async fetchPools(mint, signal) {
      const url = `${base}/onchain/networks/solana/tokens/${encodeURIComponent(mint)}/pools?page=1`;
      const response = await call(url, signal);
      const source: SourceRecord = {
        name: "coingecko_pools",
        url,
        status: response.status,
        ok: response.ok,
        fetchedAtUtc: nowIso(),
        errorCode: response.ok ? null : statusToErrorCode(response.status),
      };
      if (!response.ok) throw new UpstreamError(source.errorCode ?? "HTTP_ERROR", "Failed to fetch the pool list.", response.status);
      const json = (await readJson(response)) as { data?: RawPool[] };
      const pools = (json.data ?? [])
        .slice(0, MAX_MAPPED_POOLS)
        .map((p) => mapPool(p, mint))
        .filter((p): p is PoolCandidate => p !== null);
      return { pools, source };
    },
    async fetchOhlcv(pool, mint, beforeTimestampSec, signal) {
      const params = new URLSearchParams({
        aggregate: String(OHLCV_AGGREGATE_MINUTES),
        currency: "usd",
        token: mint,
        include_empty_intervals: "false",
        before_timestamp: String(beforeTimestampSec),
        limit: String(OHLCV_LIMIT),
      });
      const url = `${base}/onchain/networks/solana/pools/${encodeURIComponent(pool)}/ohlcv/minute?${params.toString()}`;
      const response = await call(url, signal);
      const source: SourceRecord = {
        name: "coingecko_ohlcv",
        url,
        status: response.status,
        ok: response.ok,
        fetchedAtUtc: nowIso(),
        errorCode: response.ok ? null : statusToErrorCode(response.status),
      };
      if (!response.ok) throw new UpstreamError(source.errorCode ?? "HTTP_ERROR", "Failed to fetch OHLCV.", response.status);
      const json = (await readJson(response)) as {
        data?: { attributes?: { ohlcv_list?: unknown[] } };
      };
      const rows = json.data?.attributes?.ohlcv_list ?? [];
      const candles = normalizeCandles(rows.map(parseOhlcvRow).filter((c): c is OhlcvCandle => c !== null));
      return { candles, source };
    },
  };
}

/** Build the public GeckoTerminal provider (no key). */
export function createGeckoTerminalProvider(options: { fetchImpl?: typeof fetch } = {}): MarketDataProvider {
  const fetchImpl = options.fetchImpl ?? fetch;
  const base = "https://api.geckoterminal.com/api/v2";

  async function call(url: string, signal: AbortSignal | undefined): Promise<Response> {
    try {
      return await fetchImpl(url, {
        headers: { accept: "application/json" },
        signal,
      });
    } catch (err) {
      throw new UpstreamError("UNREACHABLE", "GeckoTerminal could not be reached.", null, err);
    }
  }

  return {
    name: "geckoterminal",
    async fetchPools(mint, signal) {
      const url = `${base}/networks/solana/tokens/${encodeURIComponent(mint)}/pools?page=1`;
      const response = await call(url, signal);
      const source: SourceRecord = {
        name: "geckoterminal_pools",
        url,
        status: response.status,
        ok: response.ok,
        fetchedAtUtc: nowIso(),
        errorCode: response.ok ? null : statusToErrorCode(response.status),
      };
      if (!response.ok) throw new UpstreamError(source.errorCode ?? "HTTP_ERROR", "Failed to fetch the pool list.", response.status);
      const json = (await readJson(response)) as { data?: RawPool[] };
      const pools = (json.data ?? [])
        .slice(0, MAX_MAPPED_POOLS)
        .map((p) => mapPool(p, mint))
        .filter((p): p is PoolCandidate => p !== null);
      return { pools, source };
    },
    async fetchOhlcv(pool, mint, beforeTimestampSec, signal) {
      const params = new URLSearchParams({
        aggregate: String(OHLCV_AGGREGATE_MINUTES),
        currency: "usd",
        token: mint,
        include_empty_intervals: "false",
        before_timestamp: String(beforeTimestampSec),
        limit: String(OHLCV_LIMIT),
      });
      const url = `${base}/networks/solana/pools/${encodeURIComponent(pool)}/ohlcv/minute?${params.toString()}`;
      const response = await call(url, signal);
      const source: SourceRecord = {
        name: "geckoterminal_ohlcv",
        url,
        status: response.status,
        ok: response.ok,
        fetchedAtUtc: nowIso(),
        errorCode: response.ok ? null : statusToErrorCode(response.status),
      };
      if (!response.ok) throw new UpstreamError(source.errorCode ?? "HTTP_ERROR", "Failed to fetch OHLCV.", response.status);
      const json = (await readJson(response)) as {
        data?: { attributes?: { ohlcv_list?: unknown[] } };
      };
      const rows = json.data?.attributes?.ohlcv_list ?? [];
      const candles = normalizeCandles(rows.map(parseOhlcvRow).filter((c): c is OhlcvCandle => c !== null));
      return { candles, source };
    },
  };
}
