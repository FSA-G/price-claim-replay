/**
 * Stable warning codes for clients (finding QA-2).
 *
 * The server sends `warnings[]` with these codes (not sentences), and the UI maps them
 * to English text. API-CONTRACT.md documents them.
 */
export const WARNING_CODES = [
  /** No pool was created before the window start. */
  "NO_ELIGIBLE_POOLS",
  /** Fewer than 3 pools meet the timing rules (the value is the number of pools selected). */
  "FEWER_THAN_THREE_POOLS",
  /** OHLCV for one pool failed to load; the details are in pools[] with outcome "error". */
  "POOL_FETCH_FAILED",
] as const;

export type WarningCode = (typeof WARNING_CODES)[number];

/** Structured warning: a stable code plus optional data for the text. */
export interface WarningEntry {
  code: WarningCode;
  /** Pool count used when the code needs a number (e.g. FEWER_THAN_THREE_POOLS). */

  count?: number;
}

export function isWarningCode(value: unknown): value is WarningCode {
  return typeof value === "string" && (WARNING_CODES as readonly string[]).includes(value);
}
