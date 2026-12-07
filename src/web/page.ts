/**
 * Price Claim Replay home page (Solana theme, design in desain/v4): one intro, a three-step form,
 * and one result column.
 *
 * Dark mode is the default (`data-theme="dark"` on <html>); the header toggle switches to light.
 * No inline styles and no external assets, so the strict CSP in server/static.ts keeps working.
 * The prototype-only state switcher (.proto-bar) is intentionally absent; /states stays the QA route.
 */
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

/** One saved example: a button that loads it, plus the plain description underneath. */
export function exampleButton(example: (typeof EXAMPLES)[number], index: number): string {
  const id = `example-${escapeHtml(example.key)}`;
  return `<div class="example-case">
  <button type="button" class="example-btn" data-example="${escapeHtml(example.key)}" aria-current="false" aria-labelledby="${id}-title" aria-describedby="${id}-desc">
    <span class="example-top">
      <span class="example-name" id="${id}-title">${escapeHtml(example.name)}</span>
      <span class="example-claim-pill mono">$${escapeHtml(example.thresholdUsd)}</span>
    </span>
  </button>
  <span class="example-desc" id="${id}-desc">${escapeHtml(example.description)}</span>
  <span class="example-foot">
    <span class="tag tag-neutral">${escapeHtml(COPY.exampleLiveTag)}</span>
    <span class="mono">${escapeHtml(example.note)}</span>
  </span>
</div>`;
}

function verdictMetaForClient(): Record<string, { title: string; summary: string; tone: string; dynamicCount: boolean }> {
  const out: Record<string, { title: string; summary: string; tone: string; dynamicCount: boolean }> = {};
  for (const [key, meta] of Object.entries(VERDICT_META)) {
    out[key] = { title: meta.title, summary: meta.summary, tone: meta.tone, dynamicCount: meta.dynamicCount === true };
  }
  return out;
}

function emptyStateHtml(): string {
  return `<div class="empty-state">
        <h2 class="empty-heading">${escapeHtml(COPY.emptyHeading)}</h2>
        <p class="empty-lead">${escapeHtml(COPY.emptyLead)}</p>
        <a class="btn btn-secondary" href="#form-heading">${escapeHtml(COPY.emptyCta)}</a>
        <details class="technical-details"><summary>${escapeHtml(COPY.emptyDetails)}</summary>
          <p>${escapeHtml(COPY.emptyExplain)}</p>
          <ul>
            <li>${escapeHtml(VERDICT_META.observed_multi_pool.title)}</li>
            <li>${escapeHtml(VERDICT_META.observed_single_pool.title)}</li>
            <li>${escapeHtml(VERDICT_META.not_observed_in_sample.title)}</li>
            <li>${escapeHtml(VERDICT_META.limited_evidence.title)}</li>
          </ul>
        </details>
      </div>`;
}

export function renderHomePage(review: ReviewState | null = null): string {
  const fixture = review === null ? null : reviewFixture(review);
  const examplesHtml = EXAMPLES.map(exampleButton).join("\n");

  return `<!doctype html>
<html lang="en" data-theme="dark">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="dark light">
<meta name="description" content="Check an intraday Solana price claim against sampled pool candles before publishing.">
<title>${escapeHtml(COPY.appTitle)}</title>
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
    <a class="brand" href="#main-content">
      <span class="brand-mark" aria-hidden="true">${ICONS.brand}</span>
      <span class="brand-title">${escapeHtml(COPY.appTitle)}</span>
    </a>
    <div class="header-controls" aria-label="Theme settings">
      <button type="button" class="theme-toggle" id="theme-toggle" aria-label="${escapeHtml(COPY.themeToggleAriaToLight)}" aria-pressed="false">
        ${ICONS.sun}
        <span id="theme-label">${escapeHtml(COPY.themeToggleToLight)}</span>
      </button>
    </div>
  </div>
</header>

<main id="main-content" class="wrap">
  <section class="intro" aria-labelledby="intro-title">
    <div>
      <h1 id="intro-title">${escapeHtml(COPY.introTitle)}</h1>
      <p>${escapeHtml(COPY.introLead)}</p>
    </div>
    <div class="intro-links"><a href="#evidence">${escapeHtml(COPY.introLink)}</a></div>
  </section>

  <div class="workspace">
    <section class="claim-controls" aria-label="Claim controls and examples">
      <section class="panel control-panel" aria-labelledby="form-heading">
        <div class="panel-header">
          <h2 id="form-heading" class="panel-title">${escapeHtml(COPY.formTitle)}</h2>
          <p class="panel-sub">${escapeHtml(COPY.formSubtitle)}</p>
        </div>

        <details class="examples">
          <summary id="examples-heading">${escapeHtml(COPY.examplesTitle)}</summary>
          <p class="examples-notice">${escapeHtml(COPY.examplesNotice)}</p>
          <div class="examples-list" id="example-list">
${examplesHtml}
          </div>
        </details>

        <form id="claim-form" data-endpoint="/api/claims" novalidate>
          <div id="form-error-summary" class="form-error-summary hidden" role="alert" tabindex="-1"></div>

          <div class="field">
            <label for="mint-input" class="field-label"><span class="step-index" aria-hidden="true">1</span> ${escapeHtml(COPY.stepMint)}</label>
            <input id="mint-input" name="mint" type="text" class="input input-mono" placeholder="${escapeHtml(COPY.mintPlaceholder)}" autocomplete="off" spellcheck="false" aria-describedby="mint-help mint-error" aria-invalid="false" />
            <p id="mint-help" class="field-help">${escapeHtml(COPY.mintHelper)}</p>
            <p id="mint-error" class="field-error hidden"></p>
          </div>

          <div class="field" role="group" aria-labelledby="time-step-label">
            <div class="field-label" id="time-step-label"><span class="step-index" aria-hidden="true">2</span> ${escapeHtml(COPY.stepTime)}</div>
            <div class="utc-grid">
              <div>
                <label for="date-input" class="sub-label">${escapeHtml(COPY.dateLabel)}</label>
                <input id="date-input" name="startDate" type="date" class="input input-mono" aria-describedby="window-help window-error" aria-invalid="false" />
              </div>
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
            <div class="window-preview">
              ${escapeHtml(COPY.windowPreviewPrefix)}
              <strong id="window-preview-value" class="mono">Choose a date and start time in UTC</strong>
            </div>
            <p id="window-help" class="field-help">${escapeHtml(COPY.windowHelper)}</p>
            <p id="window-error" class="field-error hidden"></p>
          </div>

          <div class="field">
            <label for="threshold-input" class="field-label"><span class="step-index" aria-hidden="true">3</span> ${escapeHtml(COPY.stepThreshold)}</label>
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
        </form>
      </section>
    </section>

    <section class="report-col" id="evidence" aria-label="Verification report">
      <div class="report-label">
        <span class="demo-label">${escapeHtml(COPY.reportLabel)}</span>
        <a class="attribution-link" href="https://www.coingecko.com/en/api" target="_blank" rel="noopener noreferrer">${escapeHtml(COPY.attributionText)}</a>
      </div>
      <div id="live-announcer" class="sr-only" aria-live="polite" aria-atomic="true"></div>
      <div id="report-surface" class="panel" aria-busy="false">
        ${emptyStateHtml()}
      </div>
    </section>
  </div>
</main>

<footer class="site-footer">
  <div class="footer-inner">
    <span>${escapeHtml(COPY.footerText)}</span>
    <a class="attribution-link" href="https://www.coingecko.com/en/api" target="_blank" rel="noopener noreferrer">${escapeHtml(COPY.attributionText)}</a>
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
