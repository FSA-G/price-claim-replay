import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { renderCandleSvg, readoutHtml, formatCompactUsd, defaultSlot } from "../web/chart.js";
import { buildReportView, buildSlots, peakVsClaim, VERDICT_META } from "../web/report.js";
import { renderHomePage } from "../web/page.js";
import { renderStatesPage, buildStateFixtures, reviewFixture } from "../web/states.js";
import { END_MS, MINT, POOL_A, START_MS } from "./fixtures.js";
import type { ClaimsResponse, OhlcvCandle, PoolResult } from "../types.js";

const S = START_MS / 1000;

/** Realistic small-token candles (open below high, low below open, close between). */
function ohlc(index: number, high: number): OhlcvCandle {
  return { timestampSec: S + index * 300, open: high * 0.92, high, low: high * 0.9, close: high * 0.96, volumeUsd: 12000 };
}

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
    candles: Array.from({ length: 12 }, (_, i) => ohlc(i, 0.0005 + i * 0.00004)),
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

test("v4 buildSlots: lowUsd comes from the candle low, empty slots stay null, UTC label per slot", () => {
  const c = ohlc(2, 0.0006);
  const slots = buildSlots(poolResult({ candles: [c] }), new Date(START_MS).toISOString());
  assert.equal(slots.length, 12);
  assert.equal(slots[2]!.lowUsd, c.low);
  assert.equal(slots[2]!.openUsd, c.open);
  assert.equal(slots[2]!.closeUsd, c.close);
  assert.equal(slots[2]!.utcLabel, "13:10 UTC");
  assert.equal(slots[3]!.lowUsd, null, "empty slot keeps nulls");
  assert.equal(slots[0]!.utcLabel, "13:00 UTC");
});

test("v4 chart: candle bodies, price axis, claim line, peak marker, hit zones, previous/next tools, table", () => {
  const slots = buildSlots(poolResult(), new Date(START_MS).toISOString());
  const svg = renderCandleSvg({ slots, thresholdUsd: 0.0008, statusTone: "single", ariaLabel: "chart test", chartId: "pool-chart-0" });
  assert.match(svg, /viewBox="0 0 460 178"/);
  assert.match(svg, /class="chart-shell"/);
  assert.match(svg, /candle-group slot-5/);
  assert.match(svg, /Claim \$0\.0008000/);
  assert.match(svg, /Peak \$/);
  assert.equal((svg.match(/class="candle-slot-hit"/g) ?? []).length, 12);
  assert.match(svg, /id="pool-chart-0-crosshair"/);
  assert.match(svg, /id="pool-chart-0-tooltip"[^>]*transform="translate\(0,0\)"/);
  assert.match(svg, /id="pool-chart-0-readout"/);
  assert.match(svg, /data-tools="pool-chart-0"/);
  assert.match(svg, /Inspect previous candle/);
  assert.match(svg, /Inspect next candle/);
  assert.match(svg, /See all five-minute prices/);
  assert.match(svg, /<th scope="col">Open<\/th>/);
  assert.doesNotMatch(svg, /\sstyle=/, "no inline style attributes (CSP)");
  assert.doesNotMatch(svg, /https?:\/\//, "no external references");
  assert.doesNotMatch(svg, /\$-\d/, "prices are never negative");
});

test("v4 chart: the Claim pill and the Peak pill never overlap, even when the peak sits on the claim line", () => {
  // The peak candle (0.0008) touches the claim line, so both pills want the same vertical band.
  const candles = Array.from({ length: 12 }, (_, i) => ohlc(i, i === 6 ? 0.0008 : 0.0006));
  const slots = buildSlots(poolResult({ candles }), new Date(START_MS).toISOString());
  const svg = renderCandleSvg({ slots, thresholdUsd: 0.0008, statusTone: "single", ariaLabel: "overlap", chartId: "c1" });
  const pillRect = (marker: string): { x: number; y: number; w: number; h: number } => {
    const group = new RegExp(`class="${marker}"[\\s\\S]*?</g>`).exec(svg);
    assert.ok(group, `${marker} group missing`);
    const rect = /<rect x="([\d.]+)" y="([\d.]+)" width="(\d+)" height="(\d+)"/.exec(group[0]!);
    assert.ok(rect, `${marker} pill rect missing`);
    return { x: Number(rect[1]), y: Number(rect[2]), w: Number(rect[3]), h: Number(rect[4]) };
  };
  const claim = pillRect("threshold-layer");
  const peak = pillRect("peak-marker");
  const overlaps = claim.x < peak.x + peak.w && peak.x < claim.x + claim.w && claim.y < peak.y + peak.h && peak.y < claim.y + claim.h;
  assert.equal(overlaps, false, `Claim pill ${JSON.stringify(claim)} overlaps Peak pill ${JSON.stringify(peak)}`);
  assert.ok(peak.y >= 0 && claim.y >= 0, "pills stay inside the plot");
});

test("v4 chart pills: the same layout rule keeps the pills apart for a peak far from the claim line", () => {
  const candles = Array.from({ length: 12 }, (_, i) => ohlc(i, i === 2 ? 0.0009 : 0.0006));
  const slots = buildSlots(poolResult({ candles }), new Date(START_MS).toISOString());
  const svg = renderCandleSvg({ slots, thresholdUsd: 0.0008, statusTone: "single", ariaLabel: "apart", chartId: "c2" });
  const claim = /class="threshold-layer"[\s\S]*?<rect x="([\d.]+)" y="([\d.]+)"/.exec(svg);
  const peak = /class="peak-marker"[\s\S]*?<rect x="([\d.]+)" y="([\d.]+)"/.exec(svg);
  assert.ok(claim && peak, "both pills rendered");
  assert.ok(Number(peak[2]) < Number(claim[2]) - 16, "peak pill sits above the claim pill when they are far apart");
});

test("v4 chart: a pool without candles says so instead of drawing interpolated slots", () => {
  const slots = buildSlots(poolResult({ candles: [] }), new Date(START_MS).toISOString());
  const svg = renderCandleSvg({ slots, thresholdUsd: 1, statusTone: "none", ariaLabel: "empty", chartId: "c" });
  assert.match(svg, /This pool had no price records during the hour/);
  assert.doesNotMatch(svg, /candle-group/);
});

test("v4 readout: plain words, Open/High/Low/Close and volume, empty text for an empty slot", () => {
  const candles = Array.from({ length: 12 }, (_, i) => ohlc(i, i === 5 ? 0.0009 : 0.0006)).filter((_, i) => i !== 3);
  const slots = buildSlots(poolResult({ candles }), new Date(START_MS).toISOString());
  const peak = readoutHtml(slots[5], 0.0008, true);
  assert.match(peak, /Highest at 13:25 UTC/);
  const inspected = readoutHtml(slots[5], 0.0008, false);
  assert.match(inspected, /Open <strong>/);
  assert.match(inspected, /High <strong>/);
  assert.match(inspected, /Low <strong>/);
  assert.match(inspected, /Close <strong>/);
  assert.match(inspected, /Volume <strong>/);
  assert.match(inspected, /% vs claim/);
  assert.match(readoutHtml(slots[3], 0.0008), /No price records for this interval/);
  assert.equal(defaultSlot(slots)!.isPeak, true);
  assert.equal(formatCompactUsd(1_234_567), "$1.23M");
  assert.equal(formatCompactUsd(18_400), "$18.4K");
});

test("v4 report: plain-language verdicts, claim and highest price for the verdict pane", () => {
  const two = poolResult({ address: "8szGkuLTAux9XMgZ2vtY39jVSowEcpBfFfD8hXSEqdGC" });
  const view = buildReportView(response({ status: "observed_multi_pool", pools: [poolResult(), two] }));
  assert.equal(view.verdictTitle, "Yes, 2 pools reached the price");
  assert.equal(view.highestLabel, "$0.0009000");
  assert.equal(view.thresholdLabel, "$0.0008000");
  assert.match(view.peakVsClaimKpi, /^\+12\.50%$/);
  assert.equal(view.peakVsClaimTone, "pos");
  const below = buildReportView(response({ status: "not_observed_in_sample", thresholdUsd: 0.001, pools: [poolResult({ thresholdReached: false })] }));
  assert.match(below.peakVsClaimKpi, /^-10\.00%$/);
  assert.equal(below.peakVsClaimTone, "neg");
  assert.deepEqual(peakVsClaim(null, 1), { text: "N/A", tone: "none" });
  assert.match(view.summaryText, /Attribution: Data by Coingecko API \(https:\/\/www\.coingecko\.com\/en\/api\)/);
});

test("v4 report: the multi-pool title counts the pools that actually reached the price", () => {
  const two = poolResult({ address: "8szGkuLTAux9XMgZ2vtY39jVSowEcpBfFfD8hXSEqdGC" });
  const three = poolResult({ address: "AVs9TA4nWDzfPJE9gGVNJMVhcQy3V9PGazuz33BfG2RA" });
  const all = buildReportView(response({ status: "observed_multi_pool", pools: [poolResult(), two, three] }));
  assert.equal(all.verdictTitle, "Yes, 3 pools reached the price");
  const one = buildReportView(response({ status: "observed_single_pool" }));
  assert.equal(one.verdictTitle, "Yes, one pool reached the price");
  assert.equal(VERDICT_META.observed_multi_pool.dynamicCount, true);
});

test("v4 page: three steps, dark default, theme toggle, no prototype switcher, no inline styles", () => {
  const html = renderHomePage(null);
  assert.match(html, /<html lang="en" data-theme="dark">/);
  assert.match(html, /Did it hit that price\?/);
  assert.match(html, /<span class="step-index" aria-hidden="true">1<\/span> Token address/);
  assert.match(html, /<span class="step-index" aria-hidden="true">2<\/span> Start time \(UTC\)/);
  assert.match(html, /<span class="step-index" aria-hidden="true">3<\/span> Claimed price \(USD\)/);
  assert.match(html, /id="theme-toggle"/);
  assert.match(html, /<details class="examples">/);
  assert.match(html, /\/open-graph\.png/);
  assert.match(html, /Data by Coingecko API/);
  assert.doesNotMatch(html, /proto-bar/);
  assert.doesNotMatch(html, /hero-card/, "v2 hero is gone");
  assert.doesNotMatch(html, /\sstyle=/, "no inline style attributes (CSP)");
});

test("v4 page: the client payload carries the plain-language verdict copy", () => {
  const html = renderHomePage(null);
  assert.match(html, /"title":"Yes, one pool reached the price"/);
  assert.match(html, /"dynamicCount":true/);
});

test("v4 ten states: fixtures exist and the review page still loads /?review= in its iframe", () => {
  assert.deepEqual(
    buildStateFixtures().map((f) => f.key),
    ["single", "multi", "none", "limited"],
  );
  assert.ok(reviewFixture("multi"));
  assert.match(renderStatesPage(), /<iframe id="frame"[^>]*src="\/\?review=empty"/);
});

test("v4 styles: Solana tokens for both modes, reduced motion, no v2 leftovers, no external assets", () => {
  const css = readFileSync(new URL("../../public/styles.css", import.meta.url), "utf8");
  assert.match(css, /:root\[data-theme="light"\]/);
  assert.match(css, /--brand-purple: #9945ff/);
  assert.match(css, /--brand-green: #14f195/);
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)/);
  assert.doesNotMatch(css, /url\((['"]?)https?:/);
  assert.doesNotMatch(css, /@import/);
  assert.doesNotMatch(css, /\.hero-candle/, "v2 hero animation classes removed");
  assert.doesNotMatch(css, /\.proto-bar/, "v2 prototype bar removed");
});
