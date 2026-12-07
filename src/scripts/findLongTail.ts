/**
 * Find "long tail" mints (small tokens) with many pools and an intra-hour spike,
 * using public GeckoTerminal. One call per pool every 25 seconds to stay safe.
 *
 *   node dist/scripts/findLongTail.js <poolStart> <poolEnd> [poolCount] [mintBase58]
 *
 * Example: node dist/scripts/findLongTail.js 5 10 3
 */
import { createGeckoTerminalProvider } from "../connectors/marketData.js";

const THROTTLE_MS = 25_000;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

interface Snapshot {
  pool: string;
  dex: string;
  name: string;
  mint: string | null;
  candles: Array<{ ts: number; open: number; high: number; low: number; close: number; volume: number | null }>;
}

async function main(): Promise<void> {
  const start = Number(process.argv[2] ?? "0");
  const end = Number(process.argv[3] ?? "10");
  const mintArg = process.argv[4];
  const provider = createGeckoTerminalProvider();
  const base = "https://api.geckoterminal.com/api/v2";
  const res = await fetch(`${base}/networks/solana/pools?page=${start + 1}`, { headers: { accept: "application/json" } });
  if (!res.ok) {
    console.log("failed to fetch the pool list:", res.status);
    return;
  }
  const json = (await res.json()) as { data?: Array<Record<string, any>> };
  const pools = (json.data ?? []).slice(0, end - start);
  console.log(`pools ${start}..${end}: ${pools.length}`);

  const snapshots: Snapshot[] = [];
  for (const p of pools) {
    const address = String(p.attributes?.address ?? "");
    const mintId = String(p.relationships?.base_token?.data?.id ?? "");
    const mint = mintId.startsWith("solana_") ? mintId.slice("solana_".length) : null;
    const useMint = mintArg ?? mint ?? "";
    if (!address || !useMint) continue;
    await sleep(THROTTLE_MS);
    try {
      const { candles } = await provider.fetchOhlcv(address, useMint, Math.floor(Date.now() / 1000));
      snapshots.push({
        pool: address,
        dex: String(p.relationships?.dex?.data?.id ?? ""),
        name: String(p.attributes?.name ?? ""),
        mint: useMint,
        candles: candles.map((c) => ({ ts: c.timestampSec, open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volumeUsd })),
      });
      const best = [...candles].sort((a, b) => b.high / b.open - a.high / a.open)[0];
      const spike = best ? ((best.high - best.open) / best.open) * 100 : 0;
      console.log(`${address.slice(0, 10)} ${String(p.attributes?.name).slice(0, 22)} candles=${candles.length} maxSpike=${spike.toFixed(2)}% price=${p.attributes?.base_token_price_usd}`);
    } catch (err) {
      console.log(`${address.slice(0, 10)} failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  // Window summary: look for candles whose spike from the low is large.
  for (const s of snapshots) {
    const scored = s.candles
      .filter((c) => c.low > 0 && (c.volume ?? 0) > 0)
      .map((c) => ({ c, pct: ((c.high - c.low) / c.low) * 100 }))
      .sort((a, b) => b.pct - a.pct)
      .slice(0, 2);
    for (const { c, pct } of scored) {
      if (pct < 3) continue;
      const windowStart = Math.floor(c.ts / 3600) * 3600;
      console.log(
        `SPIKE mint=${s.mint} pool=${s.pool} dex=${s.dex} ts=${new Date(c.ts * 1000).toISOString()} ` +
          `low=${c.low} high=${c.high} (${pct.toFixed(2)}%) window=${new Date(windowStart * 1000).toISOString().replace(".000Z", "Z")} vol=${c.volume}`,
      );
    }
  }
}

main().catch((err) => {
  console.error("Failed:", err instanceof Error ? err.message : String(err));
  process.exit(1);
});
