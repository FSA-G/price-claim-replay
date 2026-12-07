/**
 * Optional integration tests against live sources.
 * Run only when LIVE_TESTS=1, because the public sources are rate limited.
 *
 *   $env:LIVE_TESTS="1"; $env:LIVE_MINT="So111..."; $env:LIVE_START="2026-12-05T13:00:00Z"; npm test
 */
import assert from "node:assert/strict";
import test from "node:test";
import { createCoinGeckoProvider, createGeckoTerminalProvider, type MarketDataProvider } from "../connectors/marketData.js";
import { fetchMint } from "../connectors/solanaRpc.js";
import { validateClaimsQuery } from "../lib/validate.js";

const LIVE = process.env.LIVE_TESTS === "1";
const MINT = process.env.LIVE_MINT ?? "So11111111111111111111111111111111111111112";
const START = process.env.LIVE_START ?? "";
const THRESHOLD = process.env.LIVE_THRESHOLD ?? "1";

function pickProvider(): MarketDataProvider {
  const source = (process.env.MARKET_DATA_SOURCE ?? "geckoterminal").trim();
  if (source === "coingecko") {
    return createCoinGeckoProvider({
      apiKey: (process.env.COINGECKO_API_KEY ?? "").trim(),
      keyType: (process.env.COINGECKO_KEY_TYPE ?? "pro") === "demo" ? "demo" : "pro",
    });
  }
  return createGeckoTerminalProvider();
}

test("LIVE: RPC Solana memverifikasi mint", { skip: !LIVE }, async () => {
  const result = await fetchMint(MINT, { url: (process.env.SOLANA_RPC_URL ?? "").trim() || "https://api.mainnet-beta.solana.com" });
  console.log("mint:", result.tokenProgram, "decimals:", result.decimals, "slot:", result.slot);
  assert.ok(result.slot > 0);
});

test("LIVE: real pools + OHLCV, base/quote format", { skip: !LIVE || START === "" }, async () => {
  const q = validateClaimsQuery({ mint: MINT, start: START, thresholdUsd: THRESHOLD });
  const provider = pickProvider();
  const { pools, source } = await provider.fetchPools(MINT);
  console.log(`pools: ${pools.length} (${source.name})`);
  assert.ok(pools.length > 0);
  const sides = new Set(pools.map((p) => p.requestedMintSide));
  console.log("mint sides found:", [...sides]);
  for (const p of pools.slice(0, 3)) {
    // Public GeckoTerminal allows about 2 quick calls; space the calls out.
    // Public GeckoTerminal allows about 2 quick calls; space the calls out.
    await new Promise((r) => setTimeout(r, 25_000));
    const { candles } = await provider.fetchOhlcv(p.address, MINT, Math.floor(q.endMs / 1000) - 1);
    const inWindow = candles.filter((c) => c.timestampSec * 1000 >= q.startMs && c.timestampSec * 1000 < q.endMs);
    console.log(
      `pool ${p.address.slice(0, 8)} ${p.name} side=${p.requestedMintSide} candles=${inWindow.length} first=${JSON.stringify(inWindow[0] ?? null)}`,
    );
    assert.ok(candles.every((c) => c.high >= c.low));
  }
});
