/** Price Claim Replay home page: structure follows WIREFRAME.md (10 states). */
import { COPY } from "./copy.js";
import { escapeHtml, hidden, safeJson } from "./html.js";
import { ICONS } from "./icons.js";
import { EXAMPLES } from "./examples.js";
import type { ReviewState } from "./states.js";
import { reviewFixture } from "./states.js";
import { VERDICT_META } from "./report.js";

const HOUR_OPTIONS = Array.from({ length: 24 }, (_, i) => String(i).padStart(2, "0"));
const MINUTE_OPTIONS = ["00", "05", "10", "15", "20", "25", "30", "35", "40", "45", "50", "55"];

function option(value: string, label: string, selected = false): string {
  return `<option value="${value}"${selected ? " selected" : ""}>${label}</option>`;
}

/** Neutral example tag label (finding QA-note): the live result may differ. */
export function exampleButton(example: (typeof EXAMPLES)[number], index: number): string {
  return `<button type="button" class="example-btn" data-example="${escapeHtml(example.key)}" aria-current="false">
  <span class="example-top">
    <span class="example-name">${index + 1}. ${escapeHtml(example.name)}</span>
  </span>
  <span class="example-desc">${escapeHtml(example.description)}</span>
  <span class="example-tag-line"><span class="tag tag-neutral">${escapeHtml(COPY.exampleLiveTag)}</span></span>
  <span class="example-meta mono">${escapeHtml(example.note)}</span>
</button>`;
}

function verdictMetaForClient(): Record<string, { title: string; summary: string; tone: string }> {
  const out: Record<string, { title: string; summary: string; tone: string }> = {};
  for (const [key, meta] of Object.entries(VERDICT_META)) {
    out[key] = { title: meta.title, summary: meta.summary, tone: meta.tone };
  }
  return out;
}

export function renderHomePage(review: ReviewState | null = null): string {
  const fixture = review === null ? null : reviewFixture(review);
  const examplesHtml = EXAMPLES.map(exampleButton).join("\n");
  const stepsHtml = COPY.emptySteps
    .map(([title, desc]) => `<div class="step-item"><h3 class="step-title">${escapeHtml(title)}</h3><p class="step-desc">${escapeHtml(desc)}</p></div>`)
    .join("");

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="description" content="Verify intraday Solana token price claims against sampled CoinGecko pool candles and finalized Solana mainnet mint identity.">
<title>${escapeHtml(COPY.appTitle)}: Solana Intraday Price Verification</title>
<meta property="og:type" content="website">
<meta property="og:title" content="${escapeHtml(COPY.appTitle)}">
<meta property="og:description" content="Check Solana price claims against historical data.">
<meta property="og:image" content="/open-graph.png">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="Price Claim Replay: check Solana price claims against historical data.">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${escapeHtml(COPY.appTitle)}">
<meta name="twitter:description" content="Check Solana price claims against historical data.">
<meta name="twitter:image" content="/open-graph.png">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="stylesheet" href="/styles.css">
</head>
<body>
<a class="skip-link" href="#main-content">${escapeHtml(COPY.skipLink)}</a>

<header class="site-header">
  <div class="header-inner">
    <div class="brand">
      <img class="brand-mark" src="/logo.svg" width="40" height="40" alt="">
      <div class="brand-text">
        <h1 class="brand-title">${escapeHtml(COPY.appTitle)}</h1>
        <p class="brand-tagline">${escapeHtml(COPY.appTagline)}</p>
      </div>
    </div>
    <div class="header-meta">
      <span class="meta-pill">${ICONS.clock} ${escapeHtml(COPY.alignmentBadge)}</span>
      <span class="meta-pill">${escapeHtml(COPY.modeBadge)}</span>
    </div>
  </div>
</header>

<main id="main-content" class="workbench">
  <aside class="sidebar-col" aria-label="Claim input and examples">
    <section class="panel" aria-labelledby="examples-heading">
      <div class="panel-header">
        <h2 id="examples-heading" class="panel-title">${escapeHtml(COPY.examplesTitle)}</h2>
        <p class="panel-subtitle">${escapeHtml(COPY.examplesHint)}</p>
      </div>
      <div class="live-notice" role="note">
        ${ICONS.info}
        <span>Examples replay live data from the configured market source (CoinGecko or GeckoTerminal public). Numbers can differ from the descriptions if pool data changed since 7 Dec 2026.</span>
      </div>
      <div class="example-list" id="example-list">
${examplesHtml}
      </div>
    </section>

    <section class="panel" aria-labelledby="form-heading">
      <div class="panel-header">
        <h2 id="form-heading" class="panel-title">${escapeHtml(COPY.formTitle)}</h2>
        <p class="panel-subtitle">${escapeHtml(COPY.formSubtitle)}</p>
      </div>

      <div id="form-error-summary" class="form-alert hidden" role="alert" tabindex="-1"></div>

      <form id="claim-form" data-endpoint="/api/claims" novalidate>
        <div class="field">
          <label for="mint-input" class="field-label">${escapeHtml(COPY.mintLabel)}</label>
          <input id="mint-input" name="mint" type="text" class="input input-mono" placeholder="${escapeHtml(COPY.mintPlaceholder)}" autocomplete="off" spellcheck="false" aria-describedby="mint-help mint-error" aria-invalid="false" />
          <p id="mint-help" class="field-help">${escapeHtml(COPY.mintHelper)}</p>
          <p id="mint-error" class="field-error hidden"></p>
        </div>

        <div class="field">
          <span class="field-label" id="window-group-label">${escapeHtml(COPY.windowLabel)}</span>
          <div class="utc-grid" role="group" aria-labelledby="window-group-label">
            <div>
              <label for="date-input" class="sub-label">${escapeHtml(COPY.dateLabel)}</label>
              <input id="date-input" name="startDate" type="date" class="input input-mono" aria-describedby="window-help window-error" aria-invalid="false" />
            </div>
            <div class="utc-time-row">
              <div>
                <label for="hour-input" class="sub-label">${escapeHtml(COPY.hourLabel)}</label>
                <select id="hour-input" name="startHour" class="select input-mono" aria-describedby="window-help window-error" aria-invalid="false">
${HOUR_OPTIONS.map((h) => option(h, h, h === "14")).join("")}
                </select>
              </div>
              <div>
                <label for="minute-input" class="sub-label">${escapeHtml(COPY.minuteLabel)}</label>
                <select id="minute-input" name="startMinute" class="select input-mono" aria-describedby="window-help window-error" aria-invalid="false">
${MINUTE_OPTIONS.map((m) => option(m, m, m === "15")).join("")}
                </select>
              </div>
            </div>
          </div>
          <div class="window-preview" aria-live="polite">
            <span>${escapeHtml(COPY.windowPreviewPrefix)}</span>
            <strong id="window-preview-value">Select a UTC date and 5-minute start time</strong>
          </div>
          <p id="window-help" class="field-help">${escapeHtml(COPY.windowHelper)}</p>
          <p id="window-error" class="field-error hidden"></p>
        </div>

        <div class="field">
          <label for="threshold-input" class="field-label">${escapeHtml(COPY.thresholdLabel)}</label>
          <div class="currency-wrap">
            <span class="currency-prefix" aria-hidden="true">$</span>
            <input id="threshold-input" name="thresholdUsd" type="text" inputmode="decimal" class="input input-mono" placeholder="0.0008" autocomplete="off" aria-describedby="threshold-help threshold-error" aria-invalid="false" />
          </div>
          <p id="threshold-help" class="field-help">${escapeHtml(COPY.thresholdHelper)}</p>
          <p id="threshold-error" class="field-error hidden"></p>
        </div>

        <div class="form-actions">
          <button type="submit" class="btn btn-primary" id="submit-btn">${ICONS.search} ${escapeHtml(COPY.submitBtn)}</button>
          <button type="button" class="btn btn-secondary" id="reset-btn">${escapeHtml(COPY.resetBtn)}</button>
        </div>

        <p class="form-footnote">${escapeHtml(COPY.formFootnote)}</p>
      </form>
    </section>
  </aside>

  <section class="report-col" aria-label="Verification report">
    <div id="live-announcer" class="sr-only" aria-live="polite" aria-atomic="true"></div>

    <div id="report-surface" class="panel" aria-busy="false">
      <div class="empty-state">
        <h2 class="empty-heading">${escapeHtml(COPY.emptyHeading)}</h2>
        <p class="empty-lead">${escapeHtml(COPY.emptyLead)}</p>
        <div class="steps-grid">${stepsHtml}</div>
        <p class="empty-footer-note">${escapeHtml(COPY.emptyFooterNote)}</p>
      </div>
    </div>
  </section>
</main>

<footer class="site-footer">
  <div class="footer-inner">
    <span>${escapeHtml(COPY.footerText)}</span>
    <span>${escapeHtml(COPY.footerAttributionLead)}
      <a class="attribution-link" href="https://www.coingecko.com/en/api" target="_blank" rel="noopener noreferrer">${escapeHtml(COPY.attributionText)}</a>
    </span>
  </div>
</footer>

<script type="application/json" id="app-data">${safeJson({
    copy: COPY,
    verdicts: verdictMetaForClient(),
    examples: EXAMPLES.map((e) => ({ key: e.key, name: e.name, mint: e.mint, start: e.start, thresholdUsd: e.thresholdUsd })),
    review: review,
    reviewFixture: fixture,
  })}</script>
<script src="/app.js" defer></script>
</body>
</html>`;
}

export { hidden };
