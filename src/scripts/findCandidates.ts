/**
 * One-off search for demo-case candidates from live data (mind the rate limit).
 *
 *   npm run build
 *   node dist/scripts/find-candidates.js <mint> [tokenSymbol] [poolCount]
 *
 * For each top pool: fetch the last 24 hours of OHLCV (limit 24 per call,
 * 12 calls per pool), find the five-minute candles with the highest high/open,
 * then print the hourly window that contains them. Helps pick the two demo cases:
 * one observed spike and one thin-coverage case.
 */
import { createGeckoTerminalProvider } from "../connectors/marketData.js";

const JITTER_MS = 350;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function main(): Promise<void> {
  const mint = process.argv[2];
  const symbol = process.argv[3] ?? "token";
  const maxPools = Number(process.argv[4] ?? "4");
  if (!mint) {
    console.error("Usage: node dist/scripts/find-candidates.js <mint> [symbol] [maxPools]");
    process.exit(2);
  }
  const provider = createGeckoTerminalProvider();
  const { pools } = await provider.fetchPools(mint);
  console.log(`pools found: ${pools.length}`);

  for (const p of pools.slice(0, maxPools)) {
    const all: Array<{ ts: number; open: number; high: number; volume: number | null }> = [];
    let before = Math.floor(Date.now() / 1000) + 300;
    for (let page = 0; page < 12; page += 1) {
      try {
        const { candles } = await provider.fetchOhlcv(p.address, mint, before);
        if (candles.length === 0) break;
        for (const c of candles) all.push({ ts: c.timestampSec, open: c.open, high: c.high, volume: c.volumeUsd });
        before = candles[0]!.timestampSec - 1;
      } catch (err) {
        console.log(`  ${p.address.slice(0, 8)} call ${page} failed: ${err instanceof Error ? err.message : String(err)}`);
        break;
      }
      await sleep(JITTER_MS);
    }
    if (all.length === 0) continue;
    const top = [...all].sort((a, b) => b.high - a.high).slice(0, 3);
    console.log(`\n${p.address} (${p.dex}, ${p.name}, reserve=$${p.reserveUsd}) candle=${all.length}`);
    for (const c of top) {
      const windowStart = Math.floor(c.ts / 3600) * 3600;
      const pct = c.open > 0 ? ((c.high - c.open) / c.open) * 100 : 0;
      console.log(
        `  high ${c.high.toFixed(6)} (${pct.toFixed(2)}% from open ${c.open.toFixed(6)}) at ${new Date(c.ts * 1000).toISOString()}` +
          ` -> window starts ${new Date(windowStart * 1000).toISOString().replace(".000Z", "Z")} vol=${c.volume ?? "-"}`,
      );
    }
  }
  console.log(`\nsummary: mint=${mint} symbol=${symbol}`);
}

main().catch((err) => {
  console.error("Failed:", err instanceof Error ? err.message : String(err));
  process.exit(1);
});
