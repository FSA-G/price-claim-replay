/**
 * True-OHLC candlestick chart for one pool (inline SVG, no interpolation), Solana theme.
 *
 * Twelve five-minute slots, a price axis, a dashed claim line with a pill and a Peak marker clamped
 * inside the plot. Hollow bodies mean the price rose or held, filled bodies mean it fell. Hover/focus
 * hit zones carry `data-chart`/`data-slot` so the client script moves the crosshair and tooltip through
 * SVG attributes only (no inline styles: CSP-safe). Previous/Next buttons and a five-minute table give
 * a keyboard and screen-reader path to every slot.
 */
import { escapeHtml } from "./html.js";
import { formatUsd } from "./report.js";
import type { CandleSlot } from "./report.js";
import { COPY } from "./copy.js";

export interface CandleChartInput {
  slots: CandleSlot[];
  thresholdUsd: number;
  statusTone: "multi" | "single" | "none" | "limited";
  ariaLabel: string;
  /** Unique prefix for the SVG element ids (crosshair, tooltip, readout, tools). */
  chartId?: string;
}

export const CHART_WIDTH = 460;
export const CHART_HEIGHT = 178;
const PAD_LEFT = 92;
const PAD_RIGHT = 12;
const PAD_TOP = 26;
const PAD_BOTTOM = 26;
const PLOT_WIDTH = CHART_WIDTH - PAD_LEFT - PAD_RIGHT;
const PLOT_HEIGHT = CHART_HEIGHT - PAD_TOP - PAD_BOTTOM;
const SLOT_WIDTH = PLOT_WIDTH / 12;
const BASE_Y = PAD_TOP + PLOT_HEIGHT;

/** Compact USD for volumes and reserves: $1.23M, $18.4K, $42. */
export function formatCompactUsd(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "n/a";
  if (Math.abs(value) >= 1e6) return "$" + (value / 1e6).toFixed(2) + "M";
  if (Math.abs(value) >= 1e3) return "$" + (value / 1e3).toFixed(1) + "K";
  return "$" + value.toFixed(0);
}

/** Price-axis label: exponential for dust prices, compact above 10k, adaptive otherwise. */
export function formatAxisUsd(value: number): string {
  if (!Number.isFinite(value)) return "N/A";
  if (value > 0 && value < 0.00001) return "$" + value.toExponential(2);
  if (value >= 10000) return formatCompactUsd(value);
  return formatUsd(value);
}

/** Readout row under the chart: the peak summary by default, or the inspected slot. */
export function readoutHtml(slot: CandleSlot | null | undefined, thresholdUsd: number, isPeak = false): string {
  if (!slot || slot.highUsd === null) {
    return `<span><strong class="mono">${escapeHtml(slot ? slot.utcLabel : "--")}</strong> — ${escapeHtml(COPY.readoutEmpty)}</span>`;
  }
  if (isPeak) {
    return `<span>${escapeHtml(COPY.readoutHighest)} ${escapeHtml(slot.utcLabel)} <strong>${escapeHtml(formatUsd(slot.highUsd))}</strong></span>`;
  }
  const diff = diffText(slot.highUsd, thresholdUsd);
  return (
    `<span><strong>${escapeHtml(slot.utcLabel)}</strong></span>` +
    '<span class="readout-ohlc">' +
    `<span>Open <strong>${escapeHtml(formatUsd(slot.openUsd))}</strong></span>` +
    `<span>High <strong>${escapeHtml(formatUsd(slot.highUsd))}</strong></span>` +
    `<span>Low <strong>${escapeHtml(formatUsd(slot.lowUsd))}</strong></span>` +
    `<span>Close <strong>${escapeHtml(formatUsd(slot.closeUsd))}</strong></span>` +
    `<span class="chart-extra">Volume <strong>${escapeHtml(formatCompactUsd(slot.volumeUsd))}</strong></span>` +
    `<span class="chart-extra ${diff.tone === "neg" ? "delta-neg" : "delta-pos"}">${escapeHtml(diff.text)}</span>` +
    "</span>"
  );
}

function diffText(high: number | null, thresholdUsd: number): { text: string; tone: "pos" | "neg" } {
  if (high === null || !Number.isFinite(high) || !(thresholdUsd > 0)) return { text: "N/A", tone: "pos" };
  const pct = ((high - thresholdUsd) / thresholdUsd) * 100;
  return { text: `${pct >= 0 ? "+" : ""}${pct.toFixed(2)}% vs claim`, tone: pct >= 0 ? "pos" : "neg" };
}

function emptyChart(chartId: string, ariaLabel: string, thresholdUsd: number): string {
  return (
    '<div class="chart-shell">' +
    `<div class="chart-topbar"><span>12 five-minute OHLC slots (gaps preserved)</span><span class="mono">Claim line: ${escapeHtml(formatUsd(thresholdUsd))}</span></div>` +
    `<svg class="ohlc-svg" viewBox="0 0 ${CHART_WIDTH} 120" role="img" aria-label="${escapeHtml(ariaLabel)}">` +
    `<text x="${CHART_WIDTH / 2}" y="56" text-anchor="middle" font-size="12" font-family="var(--font-mono)" fill="var(--chart-axis)">${escapeHtml(COPY.chartEmpty)}</text>` +
    "</svg>" +
    `<div class="chart-tools" data-tools="${escapeHtml(chartId)}"></div>` +
    "</div>"
  );
}

function renderLegacyCandleSvg(slots: CandleSlot[], thresholdUsd: number, ariaLabel: string, chartId: string): string {
  const active = slots.filter((s) => s.highUsd !== null);
  if (active.length === 0) return emptyChart(chartId, ariaLabel, thresholdUsd);

  const prices: number[] = [thresholdUsd];
  for (const s of active) {
    for (const v of [s.highUsd, s.lowUsd, s.openUsd, s.closeUsd]) if (v !== null && Number.isFinite(v)) prices.push(v);
  }
  const rawMax = Math.max(...prices);
  const rawMin = Math.min(...prices);
  const pad = Math.max((rawMax - rawMin) * 0.18, rawMax * 0.015, 1e-12);
  const maxVal = rawMax + pad;
  const minVal = Math.max(0, rawMin - pad * 0.7);
  const span = Math.max(maxVal - minVal, 1e-12);
  const yFor = (v: number): number => PAD_TOP + PLOT_HEIGHT - ((v - minVal) / span) * PLOT_HEIGHT;

  // Y axis: four gridlines with price labels.
  let grid = "";
  for (let g = 0; g <= 3; g += 1) {
    const ratio = g / 3;
    const gy = (PAD_TOP + ratio * PLOT_HEIGHT).toFixed(1);
    grid += `<line x1="${PAD_LEFT}" y1="${gy}" x2="${CHART_WIDTH - PAD_RIGHT}" y2="${gy}" stroke="var(--chart-grid)" stroke-width="1"/>`;
    grid += `<text class="axis-label" x="${PAD_LEFT - 6}" y="${(Number(gy) + 3.5).toFixed(1)}" text-anchor="end" font-size="11" font-family="var(--font-mono)" fill="var(--chart-axis)">${escapeHtml(formatAxisUsd(maxVal - ratio * span))}</text>`;
  }

  let candles = "";
  let hits = "";
  let peakMarker = "";
  let peakX: number | null = null;
  let peakY: number | null = null;
  let peakHigh = 0;
  for (const s of slots) {
    const slotX = PAD_LEFT + s.index * SLOT_WIDTH;
    const cx = slotX + SLOT_WIDTH / 2;
    const bodyW = Math.max(9, SLOT_WIDTH - 14);
    const bx = cx - bodyW / 2;

    if (s.highUsd === null) {
      candles += `<line x1="${bx.toFixed(1)}" y1="${(BASE_Y - 4).toFixed(1)}" x2="${(bx + bodyW).toFixed(1)}" y2="${(BASE_Y - 4).toFixed(1)}" stroke="var(--chart-empty)" stroke-width="2" stroke-dasharray="3 2"/>`;
    } else {
      const high = s.highUsd;
      const low = s.lowUsd ?? s.openUsd ?? high;
      const open = s.openUsd ?? high;
      const close = s.closeUsd ?? high;
      const yH = yFor(high);
      const yL = yFor(low);
      const yO = yFor(open);
      const yC = yFor(close);
      const rose = close >= open;
      const crossed = high >= thresholdUsd;
      const bodyTop = Math.min(yO, yC);
      const bodyH = Math.max(3, Math.abs(yC - yO));
      const stroke = rose ? "var(--chart-bull)" : "var(--chart-bear)";
      const fill = rose ? "var(--chart-field)" : stroke;
      candles +=
        `<g class="candle-group slot-${s.index}">` +
        `<line x1="${cx.toFixed(1)}" y1="${yH.toFixed(1)}" x2="${cx.toFixed(1)}" y2="${yL.toFixed(1)}" stroke="${stroke}" stroke-width="${crossed ? "2" : "1.5"}" stroke-linecap="round"/>` +
        `<rect x="${bx.toFixed(1)}" y="${bodyTop.toFixed(1)}" width="${bodyW.toFixed(1)}" height="${bodyH.toFixed(1)}" rx="2" fill="${fill}" stroke="${stroke}" stroke-width="${crossed ? "1" : "0.6"}"/>` +
        "</g>";
      if (s.isPeak) {
        peakX = cx;
        peakY = yH;
        peakHigh = high;
      }
    }

    if (s.index === 0 || s.index === 3 || s.index === 6 || s.index === 9 || s.index === 11) {
      candles += `<text class="axis-label" x="${cx.toFixed(1)}" y="${CHART_HEIGHT - 7}" text-anchor="middle" font-size="11" font-family="var(--font-mono)" fill="var(--chart-axis)">+${s.offsetMinutes}m</text>`;
    }

    const slotLabel =
      s.highUsd !== null
        ? `${s.utcLabel} — Open ${formatUsd(s.openUsd)}, High ${formatUsd(s.highUsd)}, Low ${formatUsd(s.lowUsd)}, Close ${formatUsd(s.closeUsd)}`
        : `${s.utcLabel} — No candle recorded (not interpolated)`;
    hits +=
      `<rect class="candle-slot-hit" tabindex="0" role="button" aria-label="${escapeHtml(slotLabel)}" ` +
      `data-chart="${escapeHtml(chartId)}" data-slot="${s.index}" data-cx="${cx.toFixed(1)}" ` +
      `x="${slotX.toFixed(1)}" y="${PAD_TOP}" width="${SLOT_WIDTH.toFixed(1)}" height="${PLOT_HEIGHT}"/>`;
  }

  // Pill layout: both pills are clamped inside the plot and never share a band, so a peak that sits
  // on the claim line cannot hide the Claim label (finding QA v4 #1).
  const PILL_H = 16;
  const PEAK_PILL_W = 110;
  const CLAIM_PILL_W = 98;
  const CLAIM_PILL_X = CHART_WIDTH - PAD_RIGHT - CLAIM_PILL_W;
  const threshY = yFor(thresholdUsd);
  const threshPillY = Math.max(PAD_TOP, Math.min(BASE_Y - PILL_H, threshY + 4));
  let peakPillX = 0;
  let peakPillY = 0;
  if (peakX !== null && peakY !== null) {
    peakPillX = Math.max(PAD_LEFT + 2, Math.min(CHART_WIDTH - PAD_RIGHT - PEAK_PILL_W, peakX - PEAK_PILL_W / 2));
    peakPillY = Math.max(3, peakY - 23);
    const sameBand = peakPillY < threshPillY + PILL_H + 2 && threshPillY < peakPillY + PILL_H + 2;
    const sameColumn = peakPillX < CLAIM_PILL_X + CLAIM_PILL_W && CLAIM_PILL_X < peakPillX + PEAK_PILL_W;
    if (sameBand && sameColumn) {
      // Move the Peak pill to the other side of the claim pill when there is room, else above it.
      const leftX = CLAIM_PILL_X - PEAK_PILL_W - 4;
      if (leftX >= PAD_LEFT + 2 && peakPillX + PEAK_PILL_W > leftX && peakPillX < CLAIM_PILL_X + CLAIM_PILL_W) {
        peakPillX = leftX;
      } else {
        peakPillY = Math.max(3, threshPillY - PILL_H - 4);
      }
    }
    peakMarker =
      '<g class="peak-marker">' +
      `<circle cx="${peakX.toFixed(1)}" cy="${peakY.toFixed(1)}" r="6" fill="var(--chart-peak-bg)" opacity="0.28"/>` +
      `<circle cx="${peakX.toFixed(1)}" cy="${peakY.toFixed(1)}" r="3.2" fill="var(--chart-peak-bg)"/>` +
      `<rect x="${peakPillX.toFixed(1)}" y="${peakPillY.toFixed(1)}" width="${PEAK_PILL_W}" height="${PILL_H}" rx="4" fill="var(--chart-peak-bg)"/>` +
      `<text x="${(peakPillX + PEAK_PILL_W / 2).toFixed(1)}" y="${(peakPillY + 11.2).toFixed(1)}" text-anchor="middle" font-size="10" font-weight="700" font-family="var(--font-mono)" fill="var(--chart-peak-ink)">Peak ${escapeHtml(formatUsd(peakHigh))}</text>` +
      "</g>";
  }
  const thresholdLayer =
    '<g class="threshold-layer">' +
    `<line x1="${PAD_LEFT}" y1="${threshY.toFixed(1)}" x2="${CHART_WIDTH - PAD_RIGHT}" y2="${threshY.toFixed(1)}" stroke="var(--chart-threshold)" stroke-width="1.5" stroke-dasharray="5 4"/>` +
    `<rect x="${CLAIM_PILL_X}" y="${threshPillY.toFixed(1)}" width="${CLAIM_PILL_W}" height="${PILL_H}" rx="4" fill="var(--chart-threshold-pill)"/>` +
    `<text x="${CLAIM_PILL_X + CLAIM_PILL_W / 2}" y="${(threshPillY + 11.2).toFixed(1)}" text-anchor="middle" font-size="9.5" font-weight="700" font-family="var(--font-mono)" fill="var(--chart-threshold-ink)">Claim ${escapeHtml(formatUsd(thresholdUsd))}</text>` +
    "</g>";

  const id = escapeHtml(chartId);
  const overlay =
    `<line id="${id}-crosshair" class="svg-crosshair" x1="0" y1="${PAD_TOP}" x2="0" y2="${BASE_Y}" stroke="var(--chart-crosshair)" stroke-width="1.2" stroke-dasharray="3 3"/>` +
    `<g id="${id}-tooltip" class="svg-tooltip" aria-hidden="true" transform="translate(0,0)">` +
    '<rect x="0" y="0" width="182" height="60" rx="6" fill="var(--chart-tooltip-bg)" stroke="var(--chart-tooltip-border)" stroke-width="1.2"/>' +
    `<text id="${id}-tt-t1" x="9" y="15" font-size="10" font-weight="700" font-family="var(--font-mono)" fill="var(--chart-axis)"></text>` +
    `<text id="${id}-tt-t2" x="9" y="29" font-size="9.5" font-family="var(--font-mono)" fill="var(--ink)"></text>` +
    `<text id="${id}-tt-t3" x="9" y="41" font-size="9.5" font-family="var(--font-mono)" fill="var(--ink)"></text>` +
    `<text id="${id}-tt-t4" x="9" y="53" font-size="8.2" font-family="var(--font-mono)" fill="var(--ink)"></text>` +
    "</g>";

  const tableRows = slots
    .map((s) => {
      const cells =
        s.highUsd !== null
          ? `<td>${escapeHtml(formatUsd(s.openUsd))}</td><td>${escapeHtml(formatUsd(s.highUsd))}</td><td>${escapeHtml(formatUsd(s.lowUsd))}</td><td>${escapeHtml(formatUsd(s.closeUsd))}</td>`
          : '<td colspan="4">No candle recorded</td>';
      return `<tr><th scope="row">${escapeHtml(s.utcLabel.slice(0, 5))}</th>${cells}</tr>`;
    })
    .join("");

  return (
    '<div class="chart-shell">' +
    '<div class="chart-topbar"><div class="chart-legend">' +
    `<span class="cl-item"><span class="cl-swatch"></span>${escapeHtml(COPY.chartLegendUp)}</span>` +
    `<span class="cl-item"><span class="cl-swatch sw-bear"></span>${escapeHtml(COPY.chartLegendDown)}</span>` +
    `<span class="cl-item"><span class="cl-swatch sw-thresh"></span>${escapeHtml(COPY.chartLegendThreshold)}</span>` +
    "</div></div>" +
    `<div class="chart-readout" aria-live="polite" id="${id}-readout">${readoutHtml(defaultSlot(slots), thresholdUsd, true)}</div>` +
    `<svg class="ohlc-svg" viewBox="0 0 ${CHART_WIDTH} ${CHART_HEIGHT}" role="group" aria-label="${escapeHtml(ariaLabel)}">` +
    grid +
    `<line x1="${PAD_LEFT}" y1="${BASE_Y}" x2="${CHART_WIDTH - PAD_RIGHT}" y2="${BASE_Y}" stroke="var(--border-strong)" stroke-width="1"/>` +
    candles +
    thresholdLayer +
    peakMarker +
    overlay +
    hits +
    "</svg>" +
    `<div class="chart-tools" data-tools="${id}">` +
    `<button class="btn" type="button" data-step="-1" aria-label="${escapeHtml(COPY.chartPrevAria)}">${escapeHtml(COPY.chartPrev)}</button>` +
    `<button class="btn" type="button" data-step="1" aria-label="${escapeHtml(COPY.chartNextAria)}">${escapeHtml(COPY.chartNext)}</button>` +
    "</div>" +
    '<details class="ohlc-table"><summary>' + escapeHtml(COPY.chartTableSummary) + "</summary>" +
    `<table><caption class="sr-only">${escapeHtml(COPY.chartTableCaption)}</caption>` +
    '<thead><tr><th scope="col">UTC</th><th scope="col">Open</th><th scope="col">High</th><th scope="col">Low</th><th scope="col">Close</th></tr></thead>' +
    `<tbody>${tableRows}</tbody></table></details>` +
    "</div>"
  );
}

/** Public entry point: the candlestick chart for one pool. */
export function renderCandleSvg(input: CandleChartInput): string {
  return renderLegacyCandleSvg(input.slots, input.thresholdUsd, input.ariaLabel, input.chartId ?? "chart");
}

/** Default readout slot: the peak candle, or the first slot when the pool has no candles. */
export function defaultSlot(slots: CandleSlot[]): CandleSlot | null {
  return slots.find((s) => s.isPeak) ?? slots[0] ?? null;
}

/** Compact height for the label: used in tests and in alternative text. */
export function thresholdLabel(thresholdUsd: number): string {
  return formatUsd(thresholdUsd);
}
