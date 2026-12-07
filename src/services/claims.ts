/**
 * Claim-analysis service: verify the mint -> pick pools -> fetch OHLCV
 * in parallel (at most 3) -> apply the evidence rules.
 *
 * Cache (security finding #4):
 * - Raw data is cached per `mint|startMs` (without the threshold), because the threshold does not
 *   change the data that is fetched. The threshold is applied afterwards without I/O.
 * - Short negative cache: MINT_NOT_FOUND for 5 minutes, UPSTREAM_UNAVAILABLE for 30 seconds,
 *   so a failing mint or parameter does not trigger repeated upstream calls.
 */
import type { AppConfig } from "../config.js";
import { AppError, ERROR_MESSAGES, shortErrorCode, UpstreamError } from "../errors.js";
import { TtlCache } from "../lib/cache.js";
import { Limiter } from "../lib/limits.js";
import { decideVerdict, failedPoolResult, selectPools, summarizePool } from "../lib/evidence.js";
import { toIso, validateClaimsQuery, type ClaimsQuery } from "../lib/validate.js";
import type { WarningEntry } from "../lib/warnings.js";
import type {
  ClaimsResponse,
  MintVerification,
  PoolCandidate,
  PoolResult,
  SourceRecord,
} from "../types.js";
import type { MarketDataProvider } from "../connectors/marketData.js";
import type { SolanaRpc } from "../connectors/solanaRpc.js";

const METHOD_TEXT =
  "CoinGecko 5-minute USD OHLCV candles of the requested mint in up to three Solana pools " +
  "(selected by reserve_in_usd at fetch time, created at or before the window start). " +
  "Only candles inside the 60-minute window count; a pool is evaluable with at least 3 valid candles. " +
  "Mint identity is verified read-only on Solana mainnet via getAccountInfo (jsonParsed, finalized). " +
  "Candles show observed historical prices and sample coverage; they do not guarantee execution prices " +
  "or prove the claim across the whole market.";

/** Negative-cache lifetimes (finding #4). */
export const NEGATIVE_TTL_NOT_FOUND_MS = 5 * 60 * 1000;
export const NEGATIVE_TTL_UNAVAILABLE_MS = 30 * 1000;

/** Raw data for one window: every upstream result, not yet judged against the threshold. */
export interface RawWindow {
  mint: string;
  startMs: number;
  endMs: number;
  selectedCount: number;
  pools: PoolCandidate[];
  poolResults: Array<{ pool: PoolCandidate; candles: Awaited<ReturnType<MarketDataProvider["fetchOhlcv"]>>["candles"] | null; errorCode: string | null }>;
  sources: SourceRecord[];
  warnings: WarningEntry[];
  mintVerification: MintVerification;
  observedAtMs: number;
}

export interface ClaimServiceDeps {
  config: AppConfig;
  market: MarketDataProvider;
  rpc: SolanaRpc;
  /** Raw-data cache per mint|startMs. */
  cache: TtlCache<RawWindow>;
  /** Negative cache for AppError (key = code + data key). */
  negativeCache?: TtlCache<AppError>;
  limiter: Limiter;
  now?: () => number;
}

export class ClaimService {
  private readonly deps: ClaimServiceDeps;
  private readonly now: () => number;
  private readonly negativeCache: TtlCache<AppError>;

  constructor(deps: ClaimServiceDeps) {
    this.deps = deps;
    this.now = deps.now ?? Date.now;
    this.negativeCache = deps.negativeCache ?? new TtlCache<AppError>(NEGATIVE_TTL_UNAVAILABLE_MS, this.now);
  }

  /**
   * Data key that does not depend on the threshold (finding #4).
   * Used by the server to check the cache before consuming upstream quota.
   */
  dataKey(raw: { mint?: string; start?: string }): string | null {
    const mint = (raw.mint ?? "").trim();
    const start = (raw.start ?? "").trim();
    const ms = Date.parse(start);
    if (!mint || !Number.isFinite(ms)) return null;
    return `${mint}|${ms}`;
  }

  /** True when a result for this mint|start is already cached (without calling the source). */
  isCached(raw: { mint?: string; start?: string }): boolean {
    const key = this.dataKey(raw);
    if (key === null) return false;
    return this.deps.cache.get(key) !== undefined;
  }

  /** Validate, then run the analysis; raw data is cached per mint|start. */
  async analyze(raw: { mint?: string; start?: string; thresholdUsd?: string }): Promise<ClaimsResponse> {
    const query = validateClaimsQuery(raw, { now: this.now() });
    const key = `${query.mint}|${query.startMs}`;
    const cachedError = this.negativeCache.get(key);
    if (cachedError) throw cachedError;
    let data: RawWindow;
    try {
      data = await this.deps.cache.getOrLoad(key, () => this.fetchRaw(query));
    } catch (err) {
      this.rememberFailure(key, err);
      throw err;
    }
    return this.evaluate(data, query.thresholdUsd);
  }

  /**
   * Remember a short-lived failure.
   * Security finding R2: failures caused by local load (a full queue reporting BUSY or a
   * TIMEOUT from the Limiter itself) are not cached, so a client does not
   * receive 503 for 30 seconds just because the server is busy.
   */
  private rememberFailure(key: string, err: unknown): void {
    if (err instanceof AppError && err.code === "MINT_NOT_FOUND") {
      this.negativeCache.set(key, err, NEGATIVE_TTL_NOT_FOUND_MS);
    } else if (err instanceof AppError && err.code === "UPSTREAM_UNAVAILABLE") {
      const cause = (err as { cause?: unknown }).cause;
      const localLoad = cause instanceof UpstreamError && (cause.code === "BUSY" || cause.code === "TIMEOUT");
      if (!localLoad) this.negativeCache.set(key, err, NEGATIVE_TTL_UNAVAILABLE_MS);
    }
  }

  /** Judge raw data against the threshold (pure, no I/O). */
  private evaluate(data: RawWindow, thresholdUsd: number): ClaimsResponse {
    const { config } = this.deps;
    const results: PoolResult[] = data.poolResults.map((r) =>
      r.candles === null
        ? failedPoolResult(r.pool, r.errorCode ?? "UPSTREAM_ERROR")
        : summarizePool(r.pool, r.candles, data.startMs, data.endMs, thresholdUsd),
    );
    const verdict = decideVerdict(results, data.selectedCount);
    return {
      mint: data.mint,
      startUtc: toIso(data.startMs),
      endUtc: toIso(data.endMs),
      thresholdUsd,
      status: verdict.status,
      limitedReason: verdict.limitedReason,
      pools: results,
      sources: data.sources,
      observedAtUtc: new Date(data.observedAtMs).toISOString(),
      rpcSlot: data.mintVerification.slot,
      mintVerification: data.mintVerification,
      warnings: data.warnings,
      attribution: config.attribution,
      method: METHOD_TEXT,
    };
  }

  private async fetchRaw(query: ClaimsQuery): Promise<RawWindow> {
    const { market, rpc, limiter } = this.deps;
    const sources: SourceRecord[] = [];
    const warnings: WarningEntry[] = [];

    // 1. Verify the mint through the RPC (the Limiter signal is passed on).
    const mintVerification: MintVerification = await this.verifyMint(rpc, query.mint, limiter, sources);

    // 2. Pool list.
    let pools: PoolCandidate[];
    try {
      const result = await limiter.run((signal) => market.fetchPools(query.mint, signal));
      sources.push(result.source);
      pools = result.pools;
    } catch (err) {
      sources.push({
        name: market.name === "coingecko" ? "coingecko_pools" : "geckoterminal_pools",
        url: "",
        status: err instanceof UpstreamError ? err.status : null,
        ok: false,
        fetchedAtUtc: new Date(this.now()).toISOString(),
        errorCode: shortErrorCode(err),
      });
      throw AppError.upstreamUnavailable(ERROR_MESSAGES.poolSamplingFailed, err);
    }

    // 3. Select the pool sample.
    const selected = selectPools(pools, query.startMs);
    // Warnings are sent as stable codes; the UI maps them to English text (finding QA-2).
    if (selected.length === 0) {
      warnings.push({ code: "NO_ELIGIBLE_POOLS" });
    } else if (selected.length < 3) {
      warnings.push({ code: "FEWER_THAN_THREE_POOLS", count: selected.length });
    }

    // 4. Fetch OHLCV in parallel (bounded by the limiter).
    const before = Math.floor(query.endMs / 1000) - 1;
    const poolResults = await Promise.all(
      selected.map(async (pool) => {
        try {
          const ohlcv = await limiter.run((signal) => market.fetchOhlcv(pool.address, query.mint, before, signal));
          sources.push(ohlcv.source);
          return { pool, candles: ohlcv.candles, errorCode: null as string | null };
        } catch (err) {
          const code = shortErrorCode(err);
          sources.push({
            name: market.name === "coingecko" ? "coingecko_ohlcv" : "geckoterminal_ohlcv",
            url: "",
            status: err instanceof UpstreamError ? err.status : null,
            ok: false,
            fetchedAtUtc: new Date(this.now()).toISOString(),
            errorCode: code,
          });
          warnings.push({ code: "POOL_FETCH_FAILED" });
          return { pool, candles: null, errorCode: code };
        }
      }),
    );

    return {
      mint: query.mint,
      startMs: query.startMs,
      endMs: query.endMs,
      selectedCount: selected.length,
      pools: selected,
      poolResults,
      sources,
      warnings,
      mintVerification,
      observedAtMs: this.now(),
    };
  }

  private async verifyMint(
    rpc: SolanaRpc,
    mint: string,
    limiter: Limiter,
    sources: SourceRecord[],
  ): Promise<MintVerification> {
    try {
      const result = await limiter.run((signal) => rpc.getMint(mint, signal));
      sources.push({
        name: "solana_rpc",
        url: result.explorerUrl,
        status: 200,
        ok: true,
        fetchedAtUtc: result.observedAtUtc,
        errorCode: null,
      });
      return result;
    } catch (err) {
      const code = shortErrorCode(err);
      sources.push({
        name: "solana_rpc",
        url: "",
        status: err instanceof UpstreamError ? err.status : null,
        ok: false,
        fetchedAtUtc: new Date(this.now()).toISOString(),
        errorCode: code,
      });
      // Security finding R2: a full queue or timeout caused by this server is not a source
      // outage. The cause is still attached so rememberFailure recognises local load;
      // the cause is never sent to clients.

      if (err instanceof UpstreamError && (err.code === "RPC_ACCOUNT_NOT_FOUND" || err.code === "RPC_NOT_A_MINT")) {
        throw AppError.mintNotFound();
      }
      throw AppError.upstreamUnavailable(ERROR_MESSAGES.mintVerificationFailed, err);
    }
  }
}
