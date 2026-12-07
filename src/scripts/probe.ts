/**
 * Manual probe of live sources: pools, five-minute candles, and the mint position (base/quote).
 *
 *   npm run build
 *   node dist/scripts/probe.js <mint> <startIsoUtc> [thresholdUsd]
 *
 * Example:
 *   node dist/scripts/probe.js So11111111111111111111111111111111111111112 2026-12-05T13:00:00Z 150
 *
 * The source is chosen with the MARKET_DATA_SOURCE env var (coingecko|geckoterminal).
 * Never prints the API key.
 */
import { loadConfig } from "../config.js";
import { createCoinGeckoProvider, createGeckoTerminalProvider } from "../connectors/marketData.js";
import { fetchMint } from "../connectors/solanaRpc.js";
import { decideVerdict, selectPools, summarizePool } from "../lib/evidence.js";
import { validateClaimsQuery } from "../lib/validate.js";

async function main(): Promise<void> {
  const [mint, start, threshold = "1"] = process.argv.slice(2);
  if (!mint || !start) {
    console.error("Usage: node dist/scripts/probe.js <mint> <startIsoUtc> [thresholdUsd]");
    process.exit(2);
  }
  const config = loadConfig();
  const q = validateClaimsQuery({ mint, start, thresholdUsd: threshold });
  console.log(`mint=${q.mint} window=${new Date(q.startMs).toISOString()}..${new Date(q.endMs).toISOString()} threshold=$${q.thresholdUsd}`);

  try {
    const verification = await fetchMint(q.mint, { url: config.solanaRpcUrl });
    console.log(`RPC ok: program=${verification.tokenProgram} decimals=${verification.decimals} slot=${verification.slot}`);
  } catch (err) {
    console.log("RPC failed:", err instanceof Error ? err.message : String(err));
  }

  const provider =
    config.marketDataSource === "geckoterminal"
      ? createGeckoTerminalProvider()
      : createCoinGeckoProvider({ apiKey: config.coingeckoApiKey, keyType: config.coingeckoKeyType });

  const { pools, source } = await provider.fetchPools(q.mint);
  console.log(`pools: ${pools.length} from ${source.name} status=${source.status}`);
  const selected = selectPools(pools, q.startMs);
  console.log(`selected: ${selected.map((p) => `${p.address}(${p.requestedMintSide}, reserve=${p.reserveUsd})`).join(" | ")}`);

  const before = Math.floor(q.endMs / 1000) - 1;
  const results = [];
  let first = true;
  for (const p of selected) {
    if (!first) await new Promise((resolve) => setTimeout(resolve, 25_000));
    first = false;
    try {
      const { candles, source: s } = await provider.fetchOhlcv(p.address, q.mint, before);
      const result = summarizePool(p, candles, q.startMs, q.endMs, q.thresholdUsd);
      results.push(result);
      console.log(
        `pool ${p.address} dex=${p.dex} side=${p.requestedMintSide} status=${s.status} ` +
          `rawCandles=${candles.length} inWindow=${result.candleCount} outcome=${result.outcome} ` +
          `highestHigh=${result.highestHighUsd} at=${result.highestHighAtUtc} thresholdReached=${result.thresholdReached}`,
      );
      const first = candles[0];
      const last = candles[candles.length - 1];
      if (first) console.log(`  oldest candle: ${JSON.stringify(first)}`);
      if (last) console.log(`  newest candle: ${JSON.stringify(last)}`);
    } catch (err) {
      console.log(`pool ${p.address} failed:`, err instanceof Error ? err.message : String(err));
    }
  }
  const verdict = decideVerdict(results, selected.length);
  console.log(`verdict: ${verdict.status} (${verdict.limitedReason ?? "-"})`);
}

main().catch((err) => {
  console.error("Probe failed:", err instanceof Error ? err.message : String(err));

  process.exit(1);
});
