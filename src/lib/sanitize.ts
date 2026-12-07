/**
 * Filter for text from external sources before it reaches a response, HTML, or copied text.
 *
 * Security finding #5: pool names and dex ids come from the vendor (derived from
 * token symbols that anyone can create). Control and bidi characters could
 * forge a fake "Verdict:" line in the Evidence Summary. HTML stays safe thanks to
 * escaping + CSP; what this protects is copied text and raw data.
 */

/** Control characters, bidi formatting, zero-width characters, and Unicode line/paragraph separators. */
const CONTROL_AND_BIDI =
  /[\u0000-\u001F\u007F-\u009F\u00AD\u061C\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF\u2028\u2029]/g;

/** Solana pool address: base58, 32-44 characters. */
const BASE58_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

/**
 * Clean vendor text: drop control/bidi/zero-width characters, collapse whitespace,
 * trim, and cap the length. An empty result is replaced with the fallback.
 */
export function cleanText(value: unknown, max = 64, fallback = ""): string {
  const raw = typeof value === "string" || typeof value === "number" ? String(value) : "";
  const cleaned = raw.replace(CONTROL_AND_BIDI, " ").replace(/\s+/g, " ").trim();
  if (cleaned === "") return fallback;
  // Slice by code point so emoji are not split.
  const chars = Array.from(cleaned);
  const sliced = chars.length > max ? chars.slice(0, max).join("").trim() : cleaned;
  return sliced === "" ? fallback : sliced;
}

/** True when the value is a valid Solana pool address (base58, 32-44 characters). */
export function isPoolAddress(value: unknown): value is string {
  return typeof value === "string" && BASE58_RE.test(value);
}
