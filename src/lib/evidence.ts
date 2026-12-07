/**
 * Price Claim Replay evidence rules (SPEK section 3, steps 2-4).
 *
 * Functions here are pure (no I/O) so they are easy to test.
 */
import { isInWindow } from "./validate.js";
import type { ClaimStatus, LimitedReason, OhlcvCandle, PoolCandidate, PoolResult } from "../types.js";

/** Minimum valid candles per pool for the pool to be judged. */
export const MIN_CANDLES_PER_POOL = 3;
/** Maximum number of pools analysed. */
export const MAX_POOLS = 3;

export function poolUrl(address: string): string {
  return `https://www.geckoterminal.com/solana/pools/${address}`;
}

/**
 * Pick at most three pools: they must relate to the mint, be created before or at
 * the window start, and are sorted by reserve_in_usd descending with the address as tie-breaker.
 */
export function selectPools(pools: PoolCandidate[], startMs: number): PoolCandidate[] {
  return pools
    .filter((p) => p.requestedMintSide !== null)
    .filter((p) => {
      if (p.createdAtUtc === null) return true; // tidak diketahui: tetap dipertimbangkan
      return Date.parse(p.createdAtUtc) <= startMs;
    })
    .sort((a, b) => {
      const ra = a.reserveUsd ?? -1;
      const rb = b.reserveUsd ?? -1;
      if (rb !== ra) return rb - ra;
      return a.address.localeCompare(b.address);
    })
    .slice(0, MAX_POOLS);
}

/**
 * Summarise one pool's candles inside the window.
 * A valid candle has volume > 0 and high > 0.
 */
export function summarizePool(
  pool: PoolCandidate,
  rawCandles: OhlcvCandle[],
  startMs: number,
  endMs: number,
  thresholdUsd: number,
): PoolResult {
  const inWindow = rawCandles.filter(
    (c) => isInWindow(c.timestampSec, startMs, endMs) && c.high > 0 && (c.volumeUsd === null || c.volumeUsd > 0),
  );
  const base = {
    address: pool.address,
    dex: pool.dex,
    name: pool.name,
    poolUrl: poolUrl(pool.address),
    errorCode: null as string | null,
  };

  if (inWindow.length < MIN_CANDLES_PER_POOL) {
    let highest: OhlcvCandle | null = null;
    for (const c of inWindow) if (!highest || c.high > highest.high) highest = c;
    return {
      ...base,
      outcome: "insufficient_coverage",
      candleCount: inWindow.length,
      highestHighUsd: highest ? highest.high : null,
      highestHighAtUtc: highest ? new Date(highest.timestampSec * 1000).toISOString() : null,
      thresholdReached: null,
      candles: [],
    };
  }

  let highest = inWindow[0]!;
  for (const c of inWindow) if (c.high > highest.high) highest = c;
  return {
    ...base,
    outcome: "ok",
    candleCount: inWindow.length,
    highestHighUsd: highest.high,
    highestHighAtUtc: new Date(highest.timestampSec * 1000).toISOString(),
    thresholdReached: highest.high >= thresholdUsd,
    candles: inWindow,
  };
}

/** Pools that failed to load after the sample was formed. */
export function failedPoolResult(pool: PoolCandidate, errorCode: string): PoolResult {
  return {
    address: pool.address,
    dex: pool.dex,
    name: pool.name,
    poolUrl: poolUrl(pool.address),
    outcome: "error",
    candleCount: 0,
    highestHighUsd: null,
    highestHighAtUtc: null,
    thresholdReached: null,
    errorCode,
    candles: [],
  };
}

export interface Verdict {
  status: ClaimStatus;
  limitedReason: LimitedReason | null;
}

/**
 * Determine the final status.
 * - Limited evidence when fewer than 2 pools can be judged, a pool failed, or the sample is empty.
 * - Otherwise: >=2 pools reached the threshold, 1 pool, or 0.
 */
export function decideVerdict(pools: PoolResult[], selectedPoolCount: number): Verdict {
  const failed = pools.some((p) => p.outcome === "error");
  const evaluable = pools.filter((p) => p.outcome === "ok");
  if (selectedPoolCount < 2 || failed || evaluable.length < 2) {
    const reason: LimitedReason = failed
      ? "upstream_failure"
      : selectedPoolCount < 2
        ? "fewer_than_two_pools"
        : "partial_pool_failure";
    return { status: "limited_evidence", limitedReason: reason };
  }
  const hits = evaluable.filter((p) => p.thresholdReached === true).length;
  if (hits >= 2) return { status: "observed_multi_pool", limitedReason: null };
  if (hits === 1) return { status: "observed_single_pool", limitedReason: null };
  return { status: "not_observed_in_sample", limitedReason: null };
}
