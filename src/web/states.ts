/**
 * Review-states page (/states): the 10 UI states with labelled sample data.
 *
 * For design/QA review only; it never calls the RPC or the market API.
 * The page loads inside a separate iframe (not srcdoc) because the home-page CSP
 * uses `script-src 'self'`; the iframe loads /?review=<state>.
 */
import { COPY } from "./copy.js";
import { EXAMPLES } from "./examples.js";
import { escapeHtml } from "./html.js";
import { STATE_COPY } from "./stateCopy.js";
import type { ClaimsResponse, PoolResult } from "../types.js";

const START = "2026-12-07T08:00:00Z";
const START_MS = Date.parse(START);

function poolFixture(
  address: string,
  dex: string,
  name: string,
  high: number,
  thresholdReached: boolean,
): PoolResult {
  const candles = Array.from({ length: 12 }, (_, i) => {
    const open = high * 0.82;
    const h = i === 5 ? high : high * (0.9 + (i % 3) * 0.02);
    return { timestampSec: START_MS / 1000 + i * 300, open, high: h, low: open * 0.99, close: h * 0.98, volumeUsd: 12000 + i * 500 };
  });
  return {
    address,
    dex,
    name,
    poolUrl: `https://www.geckoterminal.com/solana/pools/${address}`,
    outcome: "ok",
    candleCount: 12,
    highestHighUsd: high,
    highestHighAtUtc: new Date(START_MS + 5 * 300_000).toISOString(),
    thresholdReached,
    errorCode: null,
    candles,
  };
}

function baseResponse(overrides: Partial<ClaimsResponse>): ClaimsResponse {
  const mint = EXAMPLES[0]!.mint;
  return {
    mint,
    startUtc: new Date(START_MS).toISOString(),
    endUtc: new Date(START_MS + 3600_000).toISOString(),
    thresholdUsd: 0.0008,
    status: "observed_single_pool",
    limitedReason: null,
    pools: [],
    sources: [
      { name: "solana_rpc", url: `https://explorer.solana.com/address/${mint}`, status: 200, ok: true, fetchedAtUtc: "2026-12-07T10:29:58.000Z", errorCode: null },
      { name: "coingecko_pools", url: "", status: 200, ok: true, fetchedAtUtc: "2026-12-07T10:29:58.000Z", errorCode: null },
      { name: "coingecko_ohlcv", url: "", status: 200, ok: true, fetchedAtUtc: "2026-12-07T10:29:58.000Z", errorCode: null },
    ],
    observedAtUtc: "2026-12-07T10:30:00.000Z",
    rpcSlot: 478556622,
    mintVerification: {
      mint,
      ownerProgram: "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb",
      tokenProgram: "spl-token-2022",
      decimals: 6,
      slot: 478556622,
      commitment: "finalized",
      explorerUrl: `https://explorer.solana.com/address/${mint}`,
      observedAtUtc: "2026-12-07T10:29:58.000Z",
    },
    warnings: [],
    attribution: { text: "Data by Coingecko API", url: "https://www.coingecko.com/en/api" },
    method: "Sample fixture for design review.",
    ...overrides,
  };
}

/** 4 success results with labelled sample data (not live market data). */
export function buildStateFixtures(): Array<{ key: string; label: string; data: ClaimsResponse }> {
  const p1 = poolFixture("jHANpdyXRVPzZ8VX7PYWJk2ACNBhYerPhSv2SuqWfe2", "pumpswap", "SAMPLE / SOL", 0.00092, true);
  const p2 = poolFixture("8szGkuLTAux9XMgZ2vtY39jVSowEcpBfFfD8hXSEqdGC", "raydium", "SAMPLE / USDC", 0.00076, false);
  const p3 = poolFixture("AVs9TA4nWDzfPJE9gGVNJMVhcQy3V9PGazuz33BfG2RA", "meteora", "SAMPLE / USDC", 0.00079, false);
  const failed: PoolResult = {
    address: "2QdhepnKRTLjjSqPL1PtKNwqrUkoLee5Gqs8bvZhRdMv",
    dex: "orca",
    name: "SAMPLE / USDC",
    poolUrl: "https://www.geckoterminal.com/solana/pools/2QdhepnKRTLjjSqPL1PtKNwqrUkoLee5Gqs8bvZhRdMv",
    outcome: "error",
    candleCount: 0,
    highestHighUsd: null,
    highestHighAtUtc: null,
    thresholdReached: null,
    errorCode: "RATE_LIMITED",
    candles: [],
  };
  const thin: PoolResult = {
    ...poolFixture("AomuWng38QKWfRJMo58GdpCYTSaT6PBXH5QDL1E2yvyf", "pump-fun", "SAMPLE / SOL", 0.0005, false),
    outcome: "insufficient_coverage",
    candleCount: 1,
    candles: [poolFixture("x", "x", "x", 0.0005, false).candles[0]!],
  };
  return [
    { key: "single", label: "Single pool", data: baseResponse({ status: "observed_single_pool", pools: [p1, p2, p3] }) },
    {
      key: "multi",
      label: "Multi pool",
      data: baseResponse({
        status: "observed_multi_pool",
        pools: [poolFixture(p1.address, p1.dex, p1.name, 0.00092, true), poolFixture(p2.address, p2.dex, p2.name, 0.0008, true), p3],
      }),
    },
    {
      key: "none",
      label: "Not observed",
      data: baseResponse({ status: "not_observed_in_sample", thresholdUsd: 0.0012, pools: [p1, p2, p3].map((p) => ({ ...p, thresholdReached: false })) }),
    },
    {
      key: "limited",
      label: "Limited evidence",
      data: baseResponse({
        status: "limited_evidence",
        limitedReason: "partial_pool_failure",
        pools: [p1, thin, failed],
        warnings: [{ code: "POOL_FETCH_FAILED" }],
      }),
    },
  ];
}

export const STATE_KEYS = [
  "empty",
  "loading",
  "single",
  "multi",
  "none",
  "limited",
  "error_400",
  "error_404",
  "error_429",
  "error_503",
] as const;

export type ReviewState = (typeof STATE_KEYS)[number];

export function isReviewState(value: string | null): value is ReviewState {
  return value !== null && (STATE_KEYS as readonly string[]).includes(value);
}

/** Sample payload for one state (null when it is not a 200 result state). */
export function reviewFixture(key: string): ClaimsResponse | null {
  return buildStateFixtures().find((f) => f.key === key)?.data ?? null;
}

export function renderStatesPage(): string {
  const chips = STATE_KEYS.map((key) => {
    const label = key.startsWith("error_") ? `Error ${key.slice(6)}` : key.charAt(0).toUpperCase() + key.slice(1);
    return `<button class="chip" type="button" data-state="${key}" aria-pressed="${key === "empty" ? "true" : "false"}">${escapeHtml(label)}</button>`;
  }).join("\n  ");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(STATE_COPY.title)}</title>
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<style>
  body { margin: 0; font-family: 'Inter', 'Segoe UI', system-ui, sans-serif; background: #18211C; color: #FAFBF9; }
  .bar { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; padding: 12px 16px; border-bottom: 1px solid #394840; }
  .bar strong { margin-right: 8px; font-size: 0.9rem; }
  .bar span.hint { color: #C7D3CC; font-size: 0.8125rem; flex-basis: 100%; }
  .chip { min-height: 36px; padding: 6px 12px; border-radius: 6px; border: 1px solid #394840; background: #27342D; color: #FAFBF9; font: inherit; font-size: 0.8125rem; cursor: pointer; }
  .chip[aria-pressed="true"] { background: #0F5C4D; border-color: #9CCFC2; font-weight: 600; }
  .chip:focus-visible { outline: 2px solid #FAFBF9; outline-offset: 2px; }
  iframe { width: 100%; border: 0; display: block; height: calc(100vh - 110px); background: #F5F6F2; }
</style>
</head>
<body>
<div class="bar" role="navigation" aria-label="UI state switcher">
  <strong>${escapeHtml(STATE_COPY.title)}</strong>
  ${chips}
  <span class="hint">${escapeHtml(STATE_COPY.hint)}</span>
</div>
<iframe id="frame" title="UI state preview" src="/?review=empty"></iframe>
<script src="/states.js" defer></script>
</body>
</html>`;
}

/** Review-page script (loaded from /states.js). */
export function reviewScript(): string {
  return `(function () {
  "use strict";
  var frame = document.getElementById("frame");
  var chips = Array.prototype.slice.call(document.querySelectorAll(".chip"));
  chips.forEach(function (chip) {
    chip.addEventListener("click", function () {
      var state = chip.getAttribute("data-state");
      chips.forEach(function (c) { c.setAttribute("aria-pressed", c.getAttribute("data-state") === state ? "true" : "false"); });
      frame.setAttribute("src", "/?review=" + encodeURIComponent(state));
    });
  });
})();`;
}

export { COPY };
