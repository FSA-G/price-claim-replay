/** Twelve-slot five-minute bar chart for one pool (inline SVG, no interpolation). */
import { escapeHtml } from "./html.js";
import { formatUsd } from "./report.js";
import type { CandleSlot } from "./report.js";

export interface CandleChartInput {
  slots: CandleSlot[];
  thresholdUsd: number;
  statusTone: "multi" | "single" | "none" | "limited";
  ariaLabel: string;
}

const WIDTH = 360;
const HEIGHT = 84;
const PAD_TOP = 10;
const PAD_BOTTOM = 22;

export function renderCandleSvg(input: CandleChartInput): string {
  const values = input.slots.map((s) => s.highUsd).filter((v): v is number => v !== null && Number.isFinite(v));
  if (values.length === 0) {
    return `<svg class="candle-svg" viewBox="0 0 ${WIDTH} ${HEIGHT}" role="img" aria-label="${escapeHtml(input.ariaLabel)}"><text x="${WIDTH / 2}" y="${HEIGHT / 2}" text-anchor="middle" font-size="11" font-family="var(--font-mono)" fill="var(--ink-muted)">No active candles</text></svg>`;
  }
  const candidates = values.concat([input.thresholdUsd]);
  const maxVal = Math.max(...candidates) * 1.08;
  const minVal = Math.min(...candidates) * 0.92;
  const span = Math.max(maxVal - minVal, 1e-12);
  const plotH = HEIGHT - PAD_TOP - PAD_BOTTOM;
  const slotW = WIDTH / 12;
  const baseY = PAD_TOP + plotH;
  const yFor = (v: number): number => PAD_TOP + plotH - ((v - minVal) / span) * plotH;
  const metColor = input.statusTone === "single" ? "var(--chart-bar-single)" : "var(--chart-bar-met)";

  let bars = "";
  let peakLabel = "";
  for (const slot of input.slots) {
    const x = (slot.index * slotW + 5).toFixed(1);
    const barW = (slotW - 10).toFixed(1);
    if (slot.highUsd === null) {
      bars += `<rect x="${x}" y="${(baseY - 3).toFixed(1)}" width="${barW}" height="3" rx="1" fill="var(--chart-bar-empty)" />`;
    } else {
      const topY = yFor(slot.highUsd);
      const barH = Math.max(4, baseY - topY);
      const fill = slot.highUsd >= input.thresholdUsd ? metColor : "var(--chart-bar-below)";
      bars += `<rect x="${x}" y="${topY.toFixed(1)}" width="${barW}" height="${barH.toFixed(1)}" rx="2" fill="${fill}" />`;
      if (slot.isPeak) {
        const cx = (slot.index * slotW + slotW / 2).toFixed(1);
        bars += `<circle cx="${cx}" cy="${(topY - 3.5).toFixed(1)}" r="2.8" fill="${fill}" />`;
        peakLabel = `<text class="peak-label" x="${cx}" y="${(topY - 8).toFixed(1)}" text-anchor="middle" fill="var(--ink-secondary)">Peak</text>`;
      }
    }
    if (slot.index === 0 || slot.index === 5 || slot.index === 11) {
      const lx = (slot.index * slotW + slotW / 2).toFixed(1);
      bars += `<text x="${lx}" y="${HEIGHT - 5}" text-anchor="middle" font-size="9" font-family="var(--font-mono)" fill="var(--ink-muted)">+${slot.offsetMinutes}m</text>`;
    }
  }
  const threshY = yFor(input.thresholdUsd).toFixed(1);
  return (
    `<svg class="candle-svg" viewBox="0 0 ${WIDTH} ${HEIGHT}" role="img" aria-label="${escapeHtml(input.ariaLabel)}">` +
    `<line x1="0" y1="${baseY}" x2="${WIDTH}" y2="${baseY}" stroke="var(--chart-grid)" stroke-width="1" />` +
    bars +
    peakLabel +
    `<line x1="0" y1="${threshY}" x2="${WIDTH}" y2="${threshY}" stroke="var(--chart-threshold)" stroke-width="1.25" stroke-dasharray="4 3" />` +
    `</svg>`
  );
}

/** Compact height for the label: used in tests and in alternative text. */
export function thresholdLabel(thresholdUsd: number): string {
  return formatUsd(thresholdUsd);
}
