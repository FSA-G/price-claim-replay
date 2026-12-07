/**
 * Validation of the GET /api/claims parameters.
 *
 * Rules (SPEK section 3):
 * - mint: base58, 32-44 characters, base58 characters only.
 * - start: start of a 60-minute window that has ALREADY finished, aligned to a 5-minute UTC step.
 * - thresholdUsd: a number > 0 with at most 12 decimal places.
 * - Historical input is limited to the last 30 days.
 */
import { AppError } from "../errors.js";

export const WINDOW_MS = 60 * 60 * 1000;
export const STEP_MS = 5 * 60 * 1000;
export const MAX_LOOKBACK_MS = 30 * 24 * 60 * 60 * 1000;

const BASE58_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export interface ClaimsQuery {
  mint: string;
  startMs: number;
  endMs: number;
  thresholdUsd: number;
}

export interface ValidateOptions {
  /** "Now" in ms. Defaults to Date.now(); tests can override it. */
  now?: number;
}

function isoMs(ms: number): string {
  return new Date(ms).toISOString();
}

/** Turn an ISO string into milliseconds; records a field error when invalid. */
function parseIso(value: string, field: string, details: Record<string, string>): number {
  // Accept only ISO with Z (UTC) so there is no timezone ambiguity.
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?Z$/.test(value)) {
    details[field] = "Must be ISO-8601 UTC, e.g. 2026-12-01T13:05:00Z.";
    return Number.NaN;
  }
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) {
    details[field] = "Invalid date.";
    return Number.NaN;
  }
  // Reject dates that silently roll over (e.g. 31 Feb becoming 3 Mar) - finding #6.
  if (new Date(ms).toISOString().slice(0, 16) !== value.slice(0, 16)) {
    details[field] = "Invalid date.";
    return Number.NaN;
  }
  return ms;
}

/**
 * Validate the raw parameters (strings from the query string).
 * All problems are collected at once in a single AppError 400.
 */
export function validateClaimsQuery(
  raw: { mint?: string; start?: string; thresholdUsd?: string },
  options: ValidateOptions = {},
): ClaimsQuery {
  const now = options.now ?? Date.now();
  const details: Record<string, string> = {};

  const mint = (raw.mint ?? "").trim();
  if (!mint) details.mint = "Required: Solana mint address.";
  else if (!BASE58_RE.test(mint)) details.mint = "Not a valid Base58 mint address (32 to 44 characters).";

  const startRaw = (raw.start ?? "").trim();
  let startMs = Number.NaN;
  if (!startRaw) {
    details.start = "Required: 60-minute window start in UTC.";
  } else {
    startMs = parseIso(startRaw, "start", details);
  }

  if (Number.isFinite(startMs)) {
    if (startMs % STEP_MS !== 0) {
      details.start = "Window start must align to a 5-minute UTC step (00, 05, 10, ...).";
    } else if (startMs + WINDOW_MS > now) {
      details.start = "The 60-minute window must already be complete; choose a past hour.";
    } else if (now - startMs > MAX_LOOKBACK_MS) {
      details.start = "Historical inputs are limited to the last 30 days.";
    }
  }

  const thresholdRaw = (raw.thresholdUsd ?? "").trim();
  let thresholdUsd = Number.NaN;
  if (!thresholdRaw) {
    details.thresholdUsd = "Required: USD price threshold per token.";
  } else if (
    thresholdRaw.length > 32 ||
    !/^\d{1,15}(\.\d{1,12})?$/.test(thresholdRaw)
  ) {
    details.thresholdUsd = "Enter a positive number with up to 12 decimal places, without scientific notation.";
  } else {
    thresholdUsd = Number(thresholdRaw);
    // A huge number can become Infinity; reject it before it is used for judging - finding #6.
    if (!Number.isFinite(thresholdUsd) || !(thresholdUsd > 0)) {
      details.thresholdUsd = "Enter a positive finite number.";
    }
  }

  if (Object.keys(details).length > 0) throw AppError.validation(details);

  return {
    mint,
    startMs,
    endMs: startMs + WINDOW_MS,
    thresholdUsd,
  };
}

/** Filter candles to the window [startMs, endMs) using second timestamps. */
export function isInWindow(timestampSec: number, startMs: number, endMs: number): boolean {
  const ms = timestampSec * 1000;
  return ms >= startMs && ms < endMs;
}

/** Format for display and messages: ISO UTC. */
export function toIso(ms: number): string {
  return isoMs(ms);
}
