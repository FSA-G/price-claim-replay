/**
 * Evidence-report view model for the UI (Task 3).
 *
 * Turns a ClaimsResponse (contract in API-CONTRACT.md) into a structure
 * ready to render and copy. Pure functions, no I/O.
 *
 * Naming differences from the UI/UX design (recorded in the README):
 * - design status `multi_pool` / `single_pool` / `not_observed`
 *   -> contract `observed_multi_pool` / `observed_single_pool` / `not_observed_in_sample`.
 * - design `pool.candles` holds prices (high per slot); contract `pool.candles`
 *   holds OHLCV objects. The UI uses each candle's `high`, and an empty slot means no candle.
 */
import { cleanText } from "../lib/sanitize.js";
import type { WarningEntry } from "../lib/warnings.js";
import type { Attribution, ClaimsResponse, MintVerification, OhlcvCandle, PoolResult, SourceRecord } from "../types.js";

export const SLOT_COUNT = 12;
export const SLOT_MS = 5 * 60 * 1000;
export const MIN_CANDLES = 3;

export type VerdictKey = "observed_multi_pool" | "observed_single_pool" | "not_observed_in_sample" | "limited_evidence";

export interface VerdictMeta {
  title: string;
  summary: string;
  tone: "multi" | "single" | "none" | "limited";
  /** True when the title shows a pool count ("Yes, 2 pools reached the price"). */
  dynamicCount?: boolean;
}

export const VERDICT_META: Record<VerdictKey, VerdictMeta> = {
  observed_multi_pool: {
    title: "Yes, 2 pools reached the price",
    summary: "At least two trading pools with enough records reached the price during this hour.",
    tone: "multi",
    dynamicCount: true,
  },
  observed_single_pool: {
    title: "Yes, one pool reached the price",
    summary: "One of the pools we could check reached the price during the hour.",
    tone: "single",
  },
  not_observed_in_sample: {
    title: "The sampled pools stayed below the price",
    summary: "None of the pools we could check reached the price during the hour.",
    tone: "none",
  },
  limited_evidence: {
    title: "There isn't enough data to tell",
    summary: "Too few pools had enough price records, or some data couldn't be loaded.",
    tone: "limited",
  },
};

export interface CandleSlot {
  index: number;
  offsetMinutes: number;
  /** High price of this slot, or null when there is no candle (no interpolation). */
  highUsd: number | null;
  openUsd: number | null;
  /** Low price of this slot, from OhlcvCandle.low (needed for the full candlestick body). */
  lowUsd: number | null;
  closeUsd: number | null;
  volumeUsd: number | null;
  timestampUtc: string | null;
  /** Slot start time as "HH:MM UTC", used by the chart readout and tooltip. */
  utcLabel: string;
  isPeak: boolean;
}

export interface PoolView {
  rank: number;
  dex: string;
  pair: string;
  address: string;
  addressShort: string;
  poolUrl: string;
  reserveUsd: number | null;
  outcome: "ok" | "insufficient_coverage" | "error";
  evaluable: boolean;
  failed: boolean;
  candleCount: number;
  highUsd: number | null;
  peakCandleUtc: string | null;
  metThreshold: boolean;
  exactMatch: boolean;
  diffText: string;
  errorCode: string | null;
  slots: CandleSlot[];
  ariaLabel: string;
}

export interface SourceLink {
  label: string;
  url: string;
  meta: string | null;
}

export interface ReportView {
  verdict: VerdictMeta;
  /** Verdict title with the real pool count where the design shows one. */
  verdictTitle: string;
  statusKey: VerdictKey;
  countBadge: string;
  /** "2 / 3" KPI: evaluable pools that reached the threshold over all evaluable pools. */
  poolsMetKpi: string;
  /** Highest observed high across evaluable pools, as a signed "% vs claim" figure. */
  peakVsClaimKpi: string;
  peakVsClaimTone: "pos" | "neg" | "none";
  warnings: WarningEntry[];
  pools: PoolView[];
  sources: SourceLink[];
  summaryText: string;
  mint: string;
  programLabel: string;
  decimals: number | null;
  rpcSlot: number;
  slotLabel: string;
  startUtc: string;
  endUtc: string;
  windowLabel: string;
  thresholdUsd: number;
  thresholdLabel: string;
  /** Highest observed high across evaluable pools, formatted; "N/A" when none is evaluable. */
  highestLabel: string;
  observedAtUtc: string;
  observedLabel: string;
  explorerUrl: string;
  attribution: Attribution;
  method: string;
}

/** Adaptive USD format for small tokens. */
export function formatUsd(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "N/A";
  if (value >= 1000) return "$" + value.toLocaleString("en-US", { maximumFractionDigits: 0 });
  if (value >= 1) return "$" + value.toFixed(4);
  if (value >= 0.001) return "$" + value.toFixed(5);
  if (value >= 0.00001) return "$" + value.toFixed(7);
  return "$" + value.toFixed(9);
}

/** "2026-12-07T08:55:00.000Z" -> "2026-12-07 08:55 UTC". */
export function formatUtcShort(iso: string | null | undefined): string {
  if (!iso) return "N/A";
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "N/A";
  return new Date(ms).toISOString().slice(0, 16).replace("T", " ") + " UTC";
}

/** "2026-12-07T08:55:12.345Z" -> "2026-12-07 08:55:12 UTC". */
export function formatUtcSeconds(iso: string | null | undefined): string {
  if (!iso) return "N/A";
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "N/A";
  return new Date(ms).toISOString().slice(0, 19).replace("T", " ") + " UTC";
}

/** "2026-12-07T08:00:00.000Z" + 60 minutes -> "2026-12-07 08:00 to 09:00 UTC". */
export function formatWindow(startIso: string, endIso: string): string {
  const s = Date.parse(startIso);
  const e = Date.parse(endIso);
  if (!Number.isFinite(s) || !Number.isFinite(e)) return "N/A";
  const sd = new Date(s).toISOString();
  const ed = new Date(e).toISOString();
  const sameDay = sd.slice(0, 10) === ed.slice(0, 10);
  return sameDay ? `${sd.slice(0, 10)} ${sd.slice(11, 16)} to ${ed.slice(11, 16)} UTC` : `${sd.slice(0, 16).replace("T", " ")} to ${ed.slice(0, 16).replace("T", " ")} UTC`;
}

export function shortAddress(address: string): string {
  return address.length < 14 ? address : `${address.slice(0, 6)}...${address.slice(-6)}`;
}

export function programLabel(program: MintVerification["tokenProgram"]): string {
  if (program === "spl-token") return "SPL Token";
  if (program === "spl-token-2022") return "Token-2022";
  return "Unknown program";
}

/** Pool pair name: "MEME / SOL" comes from name; falls back to the short address. */
export function pairLabel(pool: PoolResult): string {
  const name = pool.name.trim();
  if (name && /\//.test(name) && name !== pool.address) return name;
  return shortAddress(pool.address);
}

function peakOf(candles: OhlcvCandle[]): OhlcvCandle | null {
  let peak: OhlcvCandle | null = null;
  for (const c of candles) if (!peak || c.high > peak.high) peak = c;
  return peak;
}

/**
 * Build the twelve five-minute slots for one pool.
 * Candles outside the window are ignored; a slot without a candle stays null (no interpolation).
 */
export function buildSlots(pool: PoolResult, startUtc: string): CandleSlot[] {
  const startMs = Date.parse(startUtc);
  const byIndex = new Map<number, OhlcvCandle>();
  for (const c of pool.candles) {
    const idx = Math.floor((c.timestampSec * 1000 - startMs) / SLOT_MS);
    if (idx >= 0 && idx < SLOT_COUNT) {
      const existing = byIndex.get(idx);
      if (!existing || c.timestampSec >= existing.timestampSec) byIndex.set(idx, c);
    }
  }
  const peak = peakOf(pool.candles);
  return Array.from({ length: SLOT_COUNT }, (_, index) => {
    const candle = byIndex.get(index);
    const slotStart = new Date(startMs + index * SLOT_MS).toISOString();
    return {
      index,
      offsetMinutes: index * 5,
      highUsd: candle ? candle.high : null,
      openUsd: candle ? candle.open : null,
      lowUsd: candle ? candle.low : null,
      closeUsd: candle ? candle.close : null,
      volumeUsd: candle ? candle.volumeUsd : null,
      timestampUtc: candle ? new Date(candle.timestampSec * 1000).toISOString() : null,
      utcLabel: `${slotStart.slice(11, 16)} UTC`,
      isPeak: peak !== null && candle !== undefined && candle.timestampSec === peak.timestampSec,
    };
  });
}

function diffText(pool: PoolResult, thresholdUsd: number): string {
  if (pool.outcome === "error" || pool.highestHighUsd === null) return "N/A";
  const pct = ((pool.highestHighUsd - thresholdUsd) / thresholdUsd) * 100;
  if (Math.abs(pct) < 1e-9) return "0.00% (exact match)";
  return `${pct > 0 ? "+" : ""}${pct.toFixed(2)}% vs threshold`;
}

/** Signed "peak vs claim" figure for the verdict KPI, e.g. "+14.96%". */
export function peakVsClaim(high: number | null, thresholdUsd: number): { text: string; tone: "pos" | "neg" | "none" } {
  if (high === null || !Number.isFinite(high) || !(thresholdUsd > 0)) return { text: "N/A", tone: "none" };
  const pct = ((high - thresholdUsd) / thresholdUsd) * 100;
  if (Math.abs(pct) < 1e-9) return { text: "0.00%", tone: "pos" };
  return { text: `${pct > 0 ? "+" : ""}${pct.toFixed(2)}%`, tone: pct >= 0 ? "pos" : "neg" };
}

function poolOutcomeText(pool: PoolView): string {
  if (pool.failed) return "Source fetch failed (excluded from evaluation)";
  if (!pool.evaluable) return `Insufficient candles (${pool.candleCount}/12 valid; min 3 required)`;
  if (pool.metThreshold) return pool.exactMatch ? "Met threshold (exact match)" : "Met threshold";
  return "Below threshold";
}

function buildPoolView(pool: PoolResult, rank: number, startUtc: string, thresholdUsd: number): PoolView {
  const evaluable = pool.outcome === "ok";
  const failed = pool.outcome === "error";
  const high = pool.highestHighUsd;
  const view: PoolView = {
    rank,
    dex: pool.dex || "Unknown DEX",
    pair: pairLabel(pool),
    address: pool.address,
    addressShort: shortAddress(pool.address),
    poolUrl: pool.poolUrl,
    reserveUsd: null,
    outcome: pool.outcome,
    evaluable,
    failed,
    candleCount: pool.candleCount,
    highUsd: high,
    peakCandleUtc: pool.highestHighAtUtc,
    metThreshold: pool.thresholdReached === true,
    exactMatch: high !== null && Math.abs(high - thresholdUsd) < 1e-12,
    diffText: diffText(pool, thresholdUsd),
    errorCode: pool.errorCode,
    slots: evaluable ? buildSlots(pool, startUtc) : [],
    ariaLabel: "",
  };
  const peak = formatUsd(view.highUsd);
  view.ariaLabel = failed
    ? `${view.dex} pool ${view.addressShort}: candle request failed; excluded from threshold evaluation.`
    : `${view.dex} 12 five-minute candle slots: ${view.candleCount} active candles, peak ${peak} compared to threshold ${formatUsd(thresholdUsd)}.`;
  return view;
}

/** Friendly source label. */
export function sourceLabel(source: SourceRecord): SourceLink | null {
  switch (source.name) {
    case "solana_rpc":
      return source.ok && source.url
        ? { label: "Solana Explorer: mint account (finalized)", url: source.url, meta: "getAccountInfo \u00b7 jsonParsed" }
        : null;
    case "coingecko_pools":
    case "coingecko_ohlcv":
      return { label: "CoinGecko Onchain API: Solana pools and 5-minute OHLCV", url: "https://www.coingecko.com/en/api", meta: "CoinGecko Pro/Demo" };
    case "geckoterminal_pools":
    case "geckoterminal_ohlcv":
      return {
        label: "GeckoTerminal public API: Solana pools and 5-minute OHLCV",
        url: "https://www.geckoterminal.com/solana",
        meta: "Public endpoint (same OHLCV format as CoinGecko)",
      };
    default:
      return null;
  }
}

export function buildSummaryText(report: {
  verdict: VerdictMeta;
  metCount: number;
  evaluableCount: number;
  mint: string;
  programLabel: string;
  decimals: number | null;
  startUtc: string;
  endUtc: string;
  thresholdUsd: number;
  pools: PoolView[];
  observedAtUtc: string;
  rpcSlot: number;
  attribution: Attribution;
}): string {
  const poolLines = report.pools.map((p) => {
    const highPart = p.failed ? "High: unavailable" : `High: ${formatUsd(p.highUsd)} at ${formatUtcShort(p.peakCandleUtc)}`;
    const reserve = p.reserveUsd === null ? "n/a" : formatUsd(p.reserveUsd);
    // Second layer of the vendor-text filter (security finding #5).
    const dex = cleanText(p.dex, 32, "unknown");
    const pair = cleanText(p.pair, 64, "unknown pool");
    return `${p.rank}. ${dex} (${pair}): ${highPart} | ${p.candleCount}/12 valid candles | Reserve: ${reserve} | ${poolOutcomeText(p)}`;
  });
  const decimals = report.decimals === null ? "decimals unknown" : `${report.decimals} decimals`;
  return [
    "Price Claim Replay: Evidence Summary",
    `Verdict: ${report.verdict.title} (${report.metCount} of ${report.evaluableCount} evaluable pools reached threshold)`,
    `Mint: ${report.mint} (${report.programLabel}, ${decimals})`,
    `Window (UTC): ${report.startUtc} to ${report.endUtc} (60m closed window, 5m USD candles)`,
    `Claimed threshold: ${formatUsd(report.thresholdUsd)}`,
    "",
    "Sampled pools (ordered by reserve_in_usd at observation time):",
    ...(poolLines.length > 0 ? poolLines : ["- No eligible pools were sampled for this mint and window."]),
    "",
    "Verification metadata:",
    `- Observed at: ${report.observedAtUtc}`,
    `- Solana RPC slot: ${report.rpcSlot.toLocaleString("en-US")} (finalized)`,
    `- Explorer: https://explorer.solana.com/address/${report.mint}`,
    "- Scope note: Applies only to sampled pools during this UTC hour. Candles show observed historical prices without guaranteeing execution price or full-market proof.",
    `- Attribution: ${report.attribution.text} (${report.attribution.url})`,
  ].join("\n");
}

/**
 * Build the report view. `reserves` maps a pool address -> reserve_in_usd
 * (from PoolCandidate, because the contract response carries no per-pool reserve).

 */
export function buildReportView(data: ClaimsResponse, reserves: Map<string, number | null> = new Map()): ReportView {
  const pools = data.pools.map((p, i) => {
    const view = buildPoolView(p, i + 1, data.startUtc, data.thresholdUsd);
    view.reserveUsd = reserves.has(p.address) ? (reserves.get(p.address) ?? null) : null;
    return view;
  });  const evaluable = pools.filter((p) => p.evaluable);
  const met = evaluable.filter((p) => p.metThreshold);
  const statusKey = data.status as VerdictKey;
  const verdict = VERDICT_META[statusKey] ?? VERDICT_META.limited_evidence;
  // The multi-pool title carries the real pool count ("Yes, 2 pools reached the price"), as in the design.
  const verdictTitle = verdict.dynamicCount ? `Yes, ${met.length} pools reached the price` : verdict.title;
  const bestHigh = evaluable.reduce<number | null>((best, p) => (p.highUsd !== null && (best === null || p.highUsd > best) ? p.highUsd : best), null);
  const peak = peakVsClaim(bestHigh, data.thresholdUsd);

  const sources: SourceLink[] = [];
  const seen = new Set<string>();
  for (const source of data.sources) {
    const link = sourceLabel(source);
    if (!link) continue;
    const key = `${link.label}|${link.url}`;
    if (seen.has(key)) continue;
    seen.add(key);
    sources.push(link);
  }

  const program = programLabel(data.mintVerification.tokenProgram);
  const decimals = data.mintVerification.decimals;

  const summaryText = buildSummaryText({
    verdict,
    metCount: met.length,
    evaluableCount: evaluable.length,
    mint: data.mint,
    programLabel: program,
    decimals,
    startUtc: data.startUtc,
    endUtc: data.endUtc,
    thresholdUsd: data.thresholdUsd,
    pools,
    observedAtUtc: data.observedAtUtc,
    rpcSlot: data.rpcSlot,
    attribution: data.attribution,
  });

  return {
    verdict,
    verdictTitle,
    statusKey,
    countBadge: `${met.length} of ${evaluable.length} evaluable pools met threshold`,
    poolsMetKpi: `${met.length} / ${evaluable.length}`,
    peakVsClaimKpi: peak.text,
    peakVsClaimTone: peak.tone,
    warnings: data.warnings,
    pools,
    sources,
    summaryText,
    mint: data.mint,
    programLabel: program,
    decimals,
    rpcSlot: data.rpcSlot,
    slotLabel: `Slot ${data.rpcSlot.toLocaleString("en-US")} (finalized)`,
    startUtc: data.startUtc,
    endUtc: data.endUtc,
    windowLabel: formatWindow(data.startUtc, data.endUtc),
    thresholdUsd: data.thresholdUsd,
    thresholdLabel: formatUsd(data.thresholdUsd),
    highestLabel: formatUsd(bestHigh),
    observedAtUtc: data.observedAtUtc,
    observedLabel: formatUtcSeconds(data.observedAtUtc),
    explorerUrl: data.mintVerification.explorerUrl || `https://explorer.solana.com/address/${data.mint}`,
    attribution: data.attribution,
    method: data.method,
  };
}
