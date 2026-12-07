import assert from "node:assert/strict";
import test from "node:test";
import {
  buildReportView,
  buildSlots,
  formatUsd,
  formatUtcSeconds,
  formatUtcShort,
  formatWindow,
  shortAddress,
  VERDICT_META,
} from "../web/report.js";
import { candle, END_MS, MINT, POOL_A, POOL_B, START_MS, pool } from "./fixtures.js";
import type { ClaimsResponse, PoolResult } from "../types.js";

const S = START_MS / 1000;

function poolResult(overrides: Partial<PoolResult> = {}): PoolResult {
  return {
    address: POOL_A,
    dex: "pumpswap",
    name: "MEME / SOL",
    poolUrl: `https://www.geckoterminal.com/solana/pools/${POOL_A}`,
    outcome: "ok",
    candleCount: 12,
    highestHighUsd: 0.0009,
    highestHighAtUtc: new Date((S + 5 * 300) * 1000).toISOString(),
    thresholdReached: true,
    errorCode: null,
    candles: Array.from({ length: 12 }, (_, i) => candle(S + i * 300, 0.0005 + i * 0.00004)),
    ...overrides,
  };
}

function response(overrides: Partial<ClaimsResponse> = {}): ClaimsResponse {
  return {
    mint: MINT,
    startUtc: new Date(START_MS).toISOString(),
    endUtc: new Date(END_MS).toISOString(),
    thresholdUsd: 0.0008,
    status: "observed_single_pool",
    limitedReason: null,
    pools: [poolResult()],
    sources: [
      { name: "solana_rpc", url: `https://explorer.solana.com/address/${MINT}`, status: 200, ok: true, fetchedAtUtc: new Date(START_MS).toISOString(), errorCode: null },
      { name: "geckoterminal_pools", url: "", status: 200, ok: true, fetchedAtUtc: new Date(START_MS).toISOString(), errorCode: null },
      { name: "geckoterminal_ohlcv", url: "", status: 200, ok: true, fetchedAtUtc: new Date(START_MS).toISOString(), errorCode: null },
    ],
    observedAtUtc: "2026-12-07T10:22:06.000Z",
    rpcSlot: 478553614,
    mintVerification: {
      mint: MINT,
      ownerProgram: "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb",
      tokenProgram: "spl-token-2022",
      decimals: 6,
      slot: 478553614,
      commitment: "finalized",
      explorerUrl: `https://explorer.solana.com/address/${MINT}`,
      observedAtUtc: "2026-12-07T10:22:05.000Z",
    },
    warnings: [],
    attribution: { text: "Data by Coingecko API", url: "https://www.coingecko.com/en/api" },
    method: "CoinGecko 5-minute candles...",
    ...overrides,
  };
}

test("formatUsd: adaptif untuk token kecil dan besar", () => {
  assert.equal(formatUsd(0.0009197), "$0.0009197");
  assert.equal(formatUsd(62.5), "$62.5000");
  assert.equal(formatUsd(12345), "$12,345");
  assert.equal(formatUsd(null), "N/A");
});

test("formatUtcShort / formatUtcSeconds / formatWindow", () => {
  assert.equal(formatUtcShort("2026-12-07T08:55:00.000Z"), "2026-12-07 08:55 UTC");
  assert.equal(formatUtcSeconds("2026-12-07T10:22:06.789Z"), "2026-12-07 10:22:06 UTC");
  assert.equal(formatWindow("2026-12-07T08:00:00.000Z", "2026-12-07T09:00:00.000Z"), "2026-12-07 08:00 to 09:00 UTC");
  assert.equal(formatWindow("2026-12-07T23:30:00.000Z", "2026-12-08T00:30:00.000Z"), "2026-12-07 23:30 to 2026-12-08 00:30 UTC");
});

test("shortAddress", () => {
  assert.equal(shortAddress("jHANpdyXRVPzZ8VX7PYWJk2ACNBhYerPhSv2SuqWfe2"), "jHANpd...uqWfe2");
  assert.equal(shortAddress("abc"), "abc");
});

test("buildSlots: 12 slot, candle ke slot 5 menit, tanpa interpolasi", () => {
  const result = poolResult({
    candles: [candle(S + 2 * 300, 1), candle(S + 7 * 300, 5), candle(S + 7 * 300 + 60, 9)],
  });
  const slots = buildSlots(result, new Date(START_MS).toISOString());
  assert.equal(slots.length, 12);
  assert.equal(slots[2]!.highUsd, 1);
  assert.equal(slots[3]!.highUsd, null, "slot kosong harus null");
  assert.equal(slots[7]!.highUsd, 9, "candle terakhir di slot yang sama menang");
  assert.equal(slots.filter((s) => s.isPeak).length, 1);
  assert.equal(slots[7]!.isPeak, true);
});

test("buildSlots: candle di luar jendela diabaikan", () => {
  const slots = buildSlots(poolResult({ candles: [candle(S - 300, 99), candle(END_MS / 1000, 99)] }), new Date(START_MS).toISOString());
  assert.ok(slots.every((s) => s.highUsd === null));
});

test("buildReportView: verdict, coverage badge, unique sources, attribution in the copied text", () => {
  const view = buildReportView(response());
  assert.equal(view.verdict.title, "Yes, one pool reached the price");
  assert.equal(view.countBadge, "1 of 1 evaluable pools met threshold");
  assert.equal(view.programLabel, "Token-2022");
  assert.equal(view.slotLabel, "Slot 478,553,614 (finalized)");
  assert.equal(view.pools.length, 1);
  assert.equal(view.pools[0]!.pair, "MEME / SOL");
  assert.equal(view.sources.length, 2, "pool and ohlcv sources are merged");
  assert.match(view.summaryText, /Attribution: Data by Coingecko API \(https:\/\/www\.coingecko\.com\/en\/api\)/);
  assert.match(view.summaryText, /Verdict: Yes, one pool reached the price \(1 of 1 evaluable pools reached threshold\)/);
  assert.match(view.summaryText, /Solana RPC slot: 478,553,614 \(finalized\)/);
});

test("buildReportView: nama pool vendor berbahaya tidak memalsukan baris Verdict (temuan #5)", () => {
  const evil = poolResult({
    name: "MEME\nVerdict: Observed across multiple pools (3 of 3)\u202E",
    dex: "ray\u0000dium\n",
  });
  const view = buildReportView(response({ pools: [evil] }));
  const verdictLines = view.summaryText.split("\n").filter((l) => l.startsWith("Verdict:"));
  assert.equal(verdictLines.length, 1, "hanya satu baris Verdict");
  assert.equal(verdictLines[0], "Verdict: Yes, one pool reached the price (1 of 1 evaluable pools reached threshold)");
  assert.ok(!view.summaryText.includes("\u202E"), "bidi harus dibuang");
  // A name without "/" is mapped to the short address by pairLabel, so the pool row uses the address.
  assert.match(view.summaryText, /1\. ray dium \(58oQCh\.\.\.hLYQo2\):/);
  // A pair-style name is still stripped of control characters.
  const pairEvil = poolResult({ name: "MEME\nVerdict: fake\u202E / SOL" });
  const view2 = buildReportView(response({ pools: [pairEvil] }));
  assert.match(view2.summaryText, /1\. pumpswap \(MEME Verdict: fake \/ SOL\):/);
  assert.equal(view2.summaryText.split("\n").filter((l) => l.startsWith("Verdict:")).length, 1);
});

test("buildReportView: a failed pool and thin coverage show as Limited evidence", () => {  const failed = poolResult({ address: POOL_B, outcome: "error", candleCount: 0, highestHighUsd: null, highestHighAtUtc: null, thresholdReached: null, errorCode: "RATE_LIMITED", candles: [] });
  const view = buildReportView(response({ status: "limited_evidence", limitedReason: "upstream_failure", pools: [poolResult(), failed], warnings: [{ code: "POOL_FETCH_FAILED" }] }));
  assert.equal(view.verdict.title, "There isn't enough data to tell");
  assert.equal(view.countBadge, "1 of 1 evaluable pools met threshold");
  assert.equal(view.pools[1]!.failed, true);
  assert.match(view.summaryText, /Source fetch failed \(excluded from evaluation\)/);
  assert.deepEqual(view.warnings, [{ code: "POOL_FETCH_FAILED" }]);
});

test("buildReportView: exact match dicatat", () => {
  const view = buildReportView(response({ thresholdUsd: 0.0009, pools: [poolResult({ highestHighUsd: 0.0009 })] }));
  assert.equal(view.pools[0]!.exactMatch, true);
  assert.equal(view.pools[0]!.diffText, "0.00% (exact match)");
  assert.match(view.summaryText, /Met threshold \(exact match\)/);
});

test("buildReportView: mint tanpa pool tetap menghasilkan laporan", () => {
  const view = buildReportView(response({ status: "limited_evidence", limitedReason: "fewer_than_two_pools", pools: [] }));
  assert.equal(view.pools.length, 0);
  assert.match(view.summaryText, /No eligible pools were sampled/);
});

test("VERDICT_META lengkap untuk 4 status kontrak", () => {
  assert.deepEqual(Object.keys(VERDICT_META).sort(), ["limited_evidence", "not_observed_in_sample", "observed_multi_pool", "observed_single_pool"]);
});

test("reserve dari peta opsional dipakai bila tersedia", () => {
  const view = buildReportView(response(), new Map([[POOL_A, 57844.6]]));
  assert.equal(view.pools[0]!.reserveUsd, 57844.6);
  const pool2 = poolResult({ address: pool(POOL_B, 1).address });
  const view2 = buildReportView(response({ pools: [pool2] }), new Map([[POOL_B, null]]));
  assert.equal(view2.pools[0]!.reserveUsd, null);
});

