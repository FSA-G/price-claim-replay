/** Shared fixtures for tests. */

import type { OhlcvCandle, PoolCandidate } from "../types.js";

export const MINT = "So11111111111111111111111111111111111111112";
/** 2026-12-05T13:00:00Z */
export const START_MS = Date.UTC(2026, 11, 5, 13, 0, 0);
export const END_MS = START_MS + 60 * 60 * 1000;

export function candle(tsSec: number, high: number, volume: number | null = 1000): OhlcvCandle {
  return { timestampSec: tsSec, open: high - 1, high, low: high - 2, close: high - 0.5, volumeUsd: volume };
}

export function pool(address: string, reserve: number | null, createdAtUtc: string | null = "2026-01-01T00:00:00.000Z"): PoolCandidate {
  return {
    address,
    dex: "raydium",
    name: `Pool ${address.slice(0, 4)}`,
    createdAtUtc,
    reserveUsd: reserve,
    baseToken: MINT,
    quoteToken: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    requestedMintSide: "base",
  };
}

export const POOL_A = "58oQChx4yWmvKdwLLZzBi4ChoCc2fqCUWBkwMihLYQo2";
export const POOL_B = "8szGkuLTAux9XMgZ2vtY39jVSowEcpBfFfD8hXSEqdGC";
export const POOL_C = "AVs9TA4nWDzfPJE9gGVNJMVhcQy3V9PGazuz33BfG2RA";
