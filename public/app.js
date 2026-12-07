/**
 * Price Claim Replay client script (vanilla JS, no dependencies).
 *
 * - Form validation before calling GET /api/claims.
 * - States: empty, 3-stage loading pipeline, the 4 verdict results, errors 400/404/429/503.
 * - Theme toggle (dark by default, remembered in localStorage when allowed).
 * - Copy evidence summary (with CoinGecko attribution) and preview the text.
 * - Interactive true-OHLC candlestick chart per pool: hover/focus readout + SVG tooltip.
 * - Every dynamic string is escaped before it reaches innerHTML; no inline styles (CSP-safe).
 */
(function () {
  "use strict";

  var dataEl = document.getElementById("app-data");
  var DATA = dataEl ? JSON.parse(dataEl.textContent) : { copy: {}, verdicts: {}, examples: [] };
  var COPY = DATA.copy || {};
  var VERDICTS = DATA.verdicts || {};
  var EXAMPLES = DATA.examples || [];

  var THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;
  var SLOT_MS = 5 * 60 * 1000;
  var BASE58_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
  var ATTRIBUTION_URL = "https://www.coingecko.com/en/api";

  /** Only https links are rendered; anything else falls back to the CoinGecko attribution URL. */
  function safeUrl(value) {
    var url = typeof value === "string" ? value.trim() : "";
    return /^https:\/\//i.test(url) ? url : ATTRIBUTION_URL;
  }
  var THEME_KEY = "pcr-theme";
  var VERDICT_ICONS = {
    multi: '<svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 2L3 7v6c0 5.55 3.84 10.74 9 12 5.16-1.26 9-6.45 9-12V7l-9-5z"/><path d="M8.5 12.2l2.3 2.3 4.8-5"/></svg>',
    single: '<svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v12"/><path d="M7 8l5-5 5 5"/><circle cx="12" cy="19.5" r="1.5" fill="currentColor" stroke="none"/></svg>',
    none: '<svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M8 12h8"/><path d="M15 9l-6 6"/></svg>',
    limited: '<svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><path d="M12 9v4"/><path d="M12 17h.01"/></svg>',
  };
  var CHART_W = 460;
  var CHART_H = 178;
  var PAD_L = 92;
  var PAD_R = 12;
  var PAD_T = 26;
  var PLOT_H = CHART_H - PAD_T - 26;
  var SLOT_W = (CHART_W - PAD_L - PAD_R) / 12;

  var reportSurface = document.getElementById("report-surface");
  var liveAnnouncer = document.getElementById("live-announcer");
  var exampleBtns = Array.prototype.slice.call(document.querySelectorAll(".example-btn"));

  var claimForm = document.getElementById("claim-form");
  var mintInput = document.getElementById("mint-input");
  var dateInput = document.getElementById("date-input");
  var hourInput = document.getElementById("hour-input");
  var minuteInput = document.getElementById("minute-input");
  var thresholdInput = document.getElementById("threshold-input");
  var windowPreviewValue = document.getElementById("window-preview-value");
  var resetBtn = document.getElementById("reset-btn");

  var formErrorSummary = document.getElementById("form-error-summary");
  var mintError = document.getElementById("mint-error");
  var windowError = document.getElementById("window-error");
  var thresholdError = document.getElementById("threshold-error");

  var requestSerial = 0;
  var loadingTimers = [];
  var activeCharts = {};

  /* ---------- util ---------- */

  function escapeHtml(str) {
    return String(str == null ? "" : str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  /**
   * Second layer of the vendor-text filter (security finding #5).
   * The server already filters, but copied text must not carry newlines,
   * control characters, or text-direction characters from pool/dex names.
   */
  var CONTROL_AND_BIDI = /[\u0000-\u001F\u007F-\u009F\u00AD\u061C\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF\u2028\u2029]/g;

  function cleanText(value, max, fallback) {
    var raw = value === null || value === undefined ? "" : String(value);
    var cleaned = raw.replace(CONTROL_AND_BIDI, " ").replace(/\s+/g, " ").trim();
    if (!cleaned) return fallback || "";
    var chars = Array.from(cleaned);
    var sliced = chars.length > (max || 64) ? chars.slice(0, max || 64).join("").trim() : cleaned;
    return sliced || fallback || "";
  }

  function formatUsd(val) {
    if (val === null || val === undefined || !isFinite(Number(val))) return "N/A";
    var n = Number(val);
    if (n >= 1000) return "$" + n.toLocaleString("en-US", { maximumFractionDigits: 0 });
    if (n >= 1) return "$" + n.toFixed(4);
    if (n >= 0.001) return "$" + n.toFixed(5);
    if (n >= 0.00001) return "$" + n.toFixed(7);
    return "$" + n.toFixed(9);
  }

  function formatCompactUsd(val) {
    if (val === null || val === undefined || !isFinite(Number(val))) return "n/a";
    var n = Number(val);
    if (Math.abs(n) >= 1e6) return "$" + (n / 1e6).toFixed(2) + "M";
    if (Math.abs(n) >= 1e3) return "$" + (n / 1e3).toFixed(1) + "K";
    return "$" + n.toFixed(0);
  }

  function formatUtcShort(iso) {
    if (!iso) return "N/A";
    var ms = Date.parse(iso);
    if (!isFinite(ms)) return "N/A";
    return new Date(ms).toISOString().slice(0, 16).replace("T", " ") + " UTC";
  }

  function formatUtcSeconds(iso) {
    if (!iso) return "N/A";
    var ms = Date.parse(iso);
    if (!isFinite(ms)) return "N/A";
    return new Date(ms).toISOString().slice(0, 19).replace("T", " ") + " UTC";
  }

  function formatWindow(startIso, endIso) {
    var s = Date.parse(startIso);
    var e = Date.parse(endIso);
    if (!isFinite(s) || !isFinite(e)) return "N/A";
    var sd = new Date(s).toISOString();
    var ed = new Date(e).toISOString();
    if (sd.slice(0, 10) === ed.slice(0, 10)) {
      return sd.slice(0, 10) + " " + sd.slice(11, 16) + " to " + ed.slice(11, 16) + " UTC";
    }
    return sd.slice(0, 16).replace("T", " ") + " to " + ed.slice(0, 16).replace("T", " ") + " UTC";
  }

  function truncateAddress(addr) {
    if (!addr || addr.length < 14) return addr || "";
    return addr.slice(0, 6) + "..." + addr.slice(-6);
  }

  function diffPct(high, thresholdUsd) {
    if (high === null || high === undefined || !isFinite(high) || !(thresholdUsd > 0)) return { text: "N/A", tone: "none" };
    var pct = ((high - thresholdUsd) / thresholdUsd) * 100;
    return { text: (pct >= 0 ? "+" : "") + pct.toFixed(2) + "% vs claim", tone: pct >= 0 ? "pos" : "neg" };
  }

  /** English warning text per contract code (finding QA-2). */
  var WARNING_TEXT = {
    NO_ELIGIBLE_POOLS: "No pool for this mint was created before the window start, so the sample is empty.",
    FEWER_THAN_THREE_POOLS: "Only {n} related pools met the time eligibility rule; up to 3 pools are sampled.",
    POOL_FETCH_FAILED: "One sampled pool failed to return candles; it is excluded from the threshold count (see the pool card).",
  };

  /** English error message per API code; raw server messages are never shown. */
  var ERROR_TEXT = {
    VALIDATION_ERROR: "Correct the highlighted information in the form and check the price again.",
    MINT_NOT_FOUND: "Check that you pasted the token’s own Solana address.",
    RATE_LIMITED: "Wait a moment before checking the same price again.",
    UPSTREAM_UNAVAILABLE: "We couldn’t finish looking up the token or its trading records.",
    INTERNAL: "The check could not be completed. Please try again.",
    NETWORK: "We couldn’t reach the app. Check that it is running and try again.",
  };

  function warningText(entry) {
    if (entry === null || entry === undefined) return "";
    var code = typeof entry === "string" ? entry : entry.code;
    var template = WARNING_TEXT[code];
    if (!template) return "";
    var count = typeof entry === "object" && entry.count !== undefined ? entry.count : null;
    return cleanText(template.replace("{n}", count === null ? "fewer" : String(count)), 200, "");
  }

  function errorText(code, fallback) {
    return ERROR_TEXT[code] || fallback || ERROR_TEXT.INTERNAL;
  }

  function announce(text) {
    liveAnnouncer.textContent = "";
    window.setTimeout(function () {
      liveAnnouncer.textContent = text;
    }, 30);
  }

  function clearTimers() {
    loadingTimers.forEach(function (t) {
      window.clearTimeout(t);
    });
    loadingTimers = [];
  }

  function setExampleActive(key) {
    exampleBtns.forEach(function (btn) {
      btn.setAttribute("aria-current", btn.getAttribute("data-example") === key ? "true" : "false");
    });
  }

  function setExampleBusy(key, busy) {
    exampleBtns.forEach(function (btn) {
      if (btn.getAttribute("data-example") === key) btn.setAttribute("aria-busy", busy ? "true" : "false");
    });
  }

  /* ---------- tema (gelap default, terang bila diminta) ---------- */

  function readStoredTheme() {
    try {
      var saved = window.localStorage.getItem(THEME_KEY);
      return saved === "light" || saved === "dark" ? saved : null;
    } catch (err) {
      return null;
    }
  }

  function storeTheme(theme) {
    try {
      window.localStorage.setItem(THEME_KEY, theme);
    } catch (err) {
      /* private mode or blocked storage: keep the choice for this page only */
    }
  }

  function applyTheme(theme) {
    var root = document.documentElement;
    root.setAttribute("data-theme", theme);
    var btn = document.getElementById("theme-toggle");
    var label = document.getElementById("theme-label");
    var icon = document.getElementById("theme-icon");
    var isLight = theme === "light";
    if (btn) {
      btn.setAttribute("aria-pressed", String(isLight));
      btn.setAttribute("aria-label", isLight ? COPY.themeToggleAriaToDark : COPY.themeToggleAriaToLight);
    }
    if (label) label.textContent = isLight ? COPY.themeToggleToDark : COPY.themeToggleToLight;
    if (icon) {
      icon.innerHTML = isLight
        ? '<path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"></path>'
        : '<circle cx="12" cy="12" r="5"></circle><path d="M12 1v2M12 21v2M4.22 4.22l1.42 1.42M18.36 18.36l1.42 1.42M1 12h2M21 12h2M4.22 19.78l1.42-1.42M18.36 5.64l1.42-1.42"></path>';
    }
  }

  var themeToggle = document.getElementById("theme-toggle");
  if (themeToggle) {
    themeToggle.addEventListener("click", function () {
      var next = document.documentElement.getAttribute("data-theme") === "dark" ? "light" : "dark";
      applyTheme(next);
      storeTheme(next);
    });
  }

  /* ---------- formulir ---------- */

  function updateWindowPreview() {
    var d = dateInput.value;
    var h = hourInput.value;
    var m = minuteInput.value;
    if (!d) {
      windowPreviewValue.textContent = "Select a UTC date and 5-minute start time";
      return;
    }
    var startMs = Date.parse(d + "T" + h + ":" + m + ":00Z");
    if (!isFinite(startMs)) {
      windowPreviewValue.textContent = "Invalid UTC date/time";
      return;
    }
    var endIso = new Date(startMs + 60 * 60 * 1000).toISOString();
    var endStr = endIso.slice(0, 10) === d ? endIso.slice(11, 16) + " UTC" : endIso.slice(0, 10) + " " + endIso.slice(11, 16) + " UTC";
    windowPreviewValue.textContent = d + " " + h + ":" + m + " UTC to " + endStr;
  }

  function clearFormErrors() {
    formErrorSummary.classList.add("hidden");
    formErrorSummary.innerHTML = "";
    [mintError, windowError, thresholdError].forEach(function (el) {
      el.classList.add("hidden");
      el.textContent = "";
    });
    [mintInput, dateInput, hourInput, minuteInput, thresholdInput].forEach(function (el) {
      el.setAttribute("aria-invalid", "false");
    });
  }

  function showFieldError(field, message) {
    if (field === "mint") {
      mintInput.setAttribute("aria-invalid", "true");
      mintError.textContent = message;
      mintError.classList.remove("hidden");
    } else if (field === "start") {
      [dateInput, hourInput, minuteInput].forEach(function (el) {
        el.setAttribute("aria-invalid", "true");
      });
      windowError.textContent = message;
      windowError.classList.remove("hidden");
    } else if (field === "thresholdUsd") {
      thresholdInput.setAttribute("aria-invalid", "true");
      thresholdError.textContent = message;
      thresholdError.classList.remove("hidden");
    }
  }

  /** Client-side validation follows API-CONTRACT.md; returns the list of errors. */
  function validateForm() {
    var errors = [];
    var mint = mintInput.value.trim();
    if (!mint || !BASE58_RE.test(mint)) {
      errors.push({ field: "mint", message: "Enter a valid Solana Base58 mint address (32 to 44 characters)." });
    }

    var dateVal = dateInput.value;
    var hourVal = hourInput.value;
    var minVal = minuteInput.value;
    var startMs = Date.parse(dateVal + "T" + hourVal + ":" + minVal + ":00Z");
    var now = Date.now();
    if (!dateVal || !isFinite(startMs)) {
      errors.push({ field: "start", message: "Select a valid UTC date and 5-minute start time." });
    } else if (Number(minVal) % 5 !== 0) {
      errors.push({ field: "start", message: "Window start must align to a 5-minute UTC step." });
    } else if (startMs + 60 * 60 * 1000 > now) {
      errors.push({ field: "start", message: "Window must be a completed 60-minute UTC interval within the last 30 days." });
    } else if (now - startMs > THIRTY_DAYS_MS) {
      errors.push({ field: "start", message: "Historical inputs are limited to the last 30 days." });
    }

    var thresholdRaw = thresholdInput.value.trim();
    if (!thresholdRaw || !/^\d+(\.\d{1,12})?$/.test(thresholdRaw) || Number(thresholdRaw) <= 0) {
      errors.push({ field: "thresholdUsd", message: "Enter a positive USD price threshold (e.g. 0.00420)." });
    }
    return errors;
  }

  function renderClientErrors(errors) {
    clearFormErrors();
    errors.forEach(function (e) {
      showFieldError(e.field, e.message);
    });
    formErrorSummary.innerHTML =
      "<strong>Fix " + errors.length + " " + (errors.length === 1 ? "field" : "fields") + " to replay this claim:</strong>" +
      "<ul>" + errors.map(function (e) { return "<li>" + escapeHtml(e.message) + "</li>"; }).join("") + "</ul>";
    formErrorSummary.classList.remove("hidden");
    formErrorSummary.focus();
    renderErrorState(400, "Check the highlighted fields", errorText("VALIDATION_ERROR"), errors.map(function (e) { return e.message; }), COPY.backToFormBtn, function () {
      formErrorSummary.focus();
    }, "VALIDATION_ERROR");
  }

  function applyForm(entry) {
    clearFormErrors();
    mintInput.value = entry.mint;
    dateInput.value = entry.start.slice(0, 10);
    hourInput.value = entry.start.slice(11, 13);
    minuteInput.value = entry.start.slice(14, 16);
    thresholdInput.value = String(entry.thresholdUsd);
    updateWindowPreview();
  }

  /* ---------- empty & loading states ---------- */

  function emptyStateHtml() {
    return '<div class="empty-state">' +
      '<h2 class="empty-heading">' + escapeHtml(COPY.emptyHeading) + "</h2>" +
      '<p class="empty-lead">' + escapeHtml(COPY.emptyLead) + "</p>" +
      '<a class="btn btn-secondary" href="#form-heading">' + escapeHtml(COPY.emptyCta) + "</a>" +
      '<details class="technical-details"><summary>' + escapeHtml(COPY.emptyDetails) + "</summary>" +
      "<p>" + escapeHtml(COPY.emptyExplain) + "</p>" +
      "<ul>" +
      "<li>" + escapeHtml(COPY.verdictLegendMulti) + "</li>" +
      "<li>" + escapeHtml(COPY.verdictLegendSingle) + "</li>" +
      "<li>" + escapeHtml(COPY.verdictLegendNone) + "</li>" +
      "<li>" + escapeHtml(COPY.verdictLegendLimited) + "</li>" +
      "</ul></details></div>";
  }

  function renderEmptyState() {
    activeCharts = {};
    reportSurface.setAttribute("aria-busy", "false");
    reportSurface.innerHTML = emptyStateHtml();
    announce("Showing the empty state. Choose a saved example or enter a token, time and price.");
  }

  function renderLoadingState() {
    activeCharts = {};
    reportSurface.setAttribute("aria-busy", "true");
    reportSurface.innerHTML =
      '<div class="loading-panel">' +
      '<h2 class="loading-heading">' + escapeHtml(COPY.loadingHeading) + "</h2>" +
      '<p class="loading-sub">' + escapeHtml(COPY.loadingSub) + "</p>" +
      '<div class="skeleton-stack" aria-hidden="true"><div class="skel skel-verdict"></div><div class="skel skel-chart"></div></div>' +
      "</div>";
    announce("Checking the token and its trading records.");
  }

  /* ---------- OHLC chart ---------- */

  function formatAxisUsd(value) {
    if (!isFinite(value)) return "N/A";
    if (value > 0 && value < 0.00001) return "$" + value.toExponential(2);
    if (value >= 10000) return formatCompactUsd(value);
    return formatUsd(value);
  }

  function buildSlots(pool, startUtc) {
    var startMs = Date.parse(startUtc);
    var byIndex = {};
    var peakTs = null;
    var peakHigh = -Infinity;
    (pool.candles || []).forEach(function (c) {
      var idx = Math.floor((c.timestampSec * 1000 - startMs) / SLOT_MS);
      if (idx >= 0 && idx < 12) byIndex[idx] = c;
      if (c.high > peakHigh) {
        peakHigh = c.high;
        peakTs = c.timestampSec;
      }
    });
    var slots = [];
    for (var i = 0; i < 12; i += 1) {
      var c = byIndex[i] || null;
      slots.push({
        index: i,
        offsetMin: i * 5,
        open: c ? c.open : null,
        high: c ? c.high : null,
        low: c ? c.low : null,
        close: c ? c.close : null,
        volumeUsd: c ? c.volumeUsd : null,
        isPeak: c ? c.timestampSec === peakTs : false,
        utcLabel: new Date(startMs + i * SLOT_MS).toISOString().slice(11, 16) + " UTC",
      });
    }
    return slots;
  }

  function readoutHtml(slot, thresholdUsd, isPeak) {
    if (!slot || slot.high === null) {
      return '<span><strong class="mono">' + escapeHtml(slot ? slot.utcLabel : "--") + "</strong> \u2014 " + escapeHtml(COPY.readoutEmpty) + "</span>";
    }
    if (isPeak) {
      return "<span>" + escapeHtml(COPY.readoutHighest) + " " + escapeHtml(slot.utcLabel) + " <strong>" + escapeHtml(formatUsd(slot.high)) + "</strong></span>";
    }
    var d = diffPct(slot.high, thresholdUsd);
    return (
      "<span><strong>" + escapeHtml(slot.utcLabel) + "</strong></span>" +
      '<span class="readout-ohlc">' +
      "<span>Open <strong>" + escapeHtml(formatUsd(slot.open)) + "</strong></span>" +
      "<span>High <strong>" + escapeHtml(formatUsd(slot.high)) + "</strong></span>" +
      "<span>Low <strong>" + escapeHtml(formatUsd(slot.low)) + "</strong></span>" +
      "<span>Close <strong>" + escapeHtml(formatUsd(slot.close)) + "</strong></span>" +
      '<span class="chart-extra">Volume <strong>' + escapeHtml(formatCompactUsd(slot.volumeUsd)) + "</strong></span>" +
      '<span class="chart-extra ' + (d.tone === "neg" ? "delta-neg" : "delta-pos") + '">' + escapeHtml(d.text) + "</span>" +
      "</span>"
    );
  }

  function renderCandleSvg(pool, thresholdUsd, chartId) {
    var slots = buildSlots(pool, reportStartUtc);
    var ariaLabel = pool.dex + " 12 five-minute OHLC candle slots: " + pool.candleCount + " active candles, peak " + formatUsd(pool.highestHighUsd) + " compared to threshold " + formatUsd(thresholdUsd) + ".";
    var prices = [thresholdUsd];
    slots.forEach(function (s) {
      if (s.high !== null) [s.high, s.low, s.open, s.close].forEach(function (v) { if (v !== null && isFinite(v)) prices.push(v); });
    });
    if (prices.length === 1) {
      return '<div class="chart-shell"><div class="chart-topbar"><span>12 five-minute OHLC slots (gaps preserved)</span><span class="mono">Claim line: ' + escapeHtml(formatUsd(thresholdUsd)) + '</span></div>' +
        '<svg class="ohlc-svg" viewBox="0 0 ' + CHART_W + ' 120" role="img" aria-label="' + escapeHtml(ariaLabel) + '">' +
        '<text x="230" y="56" text-anchor="middle" font-size="12" font-family="var(--font-mono)" fill="var(--chart-axis)">' + escapeHtml(COPY.chartEmpty) + "</text></svg>" +
        '<div class="chart-tools" data-tools="' + escapeHtml(chartId) + '"></div></div>';
    }
    var rawMax = Math.max.apply(null, prices);
    var rawMin = Math.min.apply(null, prices);
    var pad = Math.max((rawMax - rawMin) * 0.18, rawMax * 0.015, 1e-12);
    var maxVal = rawMax + pad;
    var minVal = Math.max(0, rawMin - pad * 0.7);
    var span = Math.max(maxVal - minVal, 1e-12);
    function yFor(v) {
      return PAD_T + PLOT_H - ((v - minVal) / span) * PLOT_H;
    }
    var grid = "";
    for (var g = 0; g <= 3; g += 1) {
      var ratio = g / 3;
      var gy = (PAD_T + ratio * PLOT_H).toFixed(1);
      grid += '<line x1="' + PAD_L + '" y1="' + gy + '" x2="' + (CHART_W - PAD_R) + '" y2="' + gy + '" stroke="var(--chart-grid)" stroke-width="1"/>';
      grid += '<text class="axis-label" x="' + (PAD_L - 6) + '" y="' + (Number(gy) + 3.5).toFixed(1) + '" text-anchor="end" font-size="11" font-family="var(--font-mono)" fill="var(--chart-axis)">' + escapeHtml(formatAxisUsd(maxVal - ratio * span)) + "</text>";
    }
    var candles = "";
    var hits = "";
    var peakMarker = "";
    var peakX = null;
    var peakY = null;
    var peakHigh = 0;
    var peakPillX = 0;
    var peakPillY = 0;
    var tableRows = "";
    slots.forEach(function (s) {
      var sx = PAD_L + s.index * SLOT_W;
      var cx = sx + SLOT_W / 2;
      var bodyW = Math.max(9, SLOT_W - 14);
      var bx = cx - bodyW / 2;
      if (s.high === null) {
        candles += '<line x1="' + bx.toFixed(1) + '" y1="' + (PAD_T + PLOT_H - 4).toFixed(1) + '" x2="' + (bx + bodyW).toFixed(1) + '" y2="' + (PAD_T + PLOT_H - 4).toFixed(1) + '" stroke="var(--chart-empty)" stroke-width="2" stroke-dasharray="3 2"/>';
      } else {
        var yH = yFor(s.high);
        var yL = yFor(s.low === null ? s.high : s.low);
        var yO = yFor(s.open === null ? s.high : s.open);
        var yC = yFor(s.close === null ? s.high : s.close);
        var rose = s.close >= s.open;
        var crossed = s.high >= thresholdUsd;
        var bodyTop = Math.min(yO, yC);
        var bodyH = Math.max(3, Math.abs(yC - yO));
        var stroke = rose ? "var(--chart-bull)" : "var(--chart-bear)";
        var fill = rose ? "var(--chart-field)" : stroke;
        candles += '<g class="candle-group slot-' + s.index + '">' +
          '<line x1="' + cx.toFixed(1) + '" y1="' + yH.toFixed(1) + '" x2="' + cx.toFixed(1) + '" y2="' + yL.toFixed(1) + '" stroke="' + stroke + '" stroke-width="' + (crossed ? "2" : "1.5") + '" stroke-linecap="round"/>' +
          '<rect x="' + bx.toFixed(1) + '" y="' + bodyTop.toFixed(1) + '" width="' + bodyW.toFixed(1) + '" height="' + bodyH.toFixed(1) + '" rx="2" fill="' + fill + '" stroke="' + stroke + '" stroke-width="' + (crossed ? "1" : "0.6") + '"/></g>';
        if (s.isPeak) {
          peakX = cx;
          peakY = yH;
          peakHigh = s.high;
        }
        tableRows += '<tr><th scope="row">' + escapeHtml(s.utcLabel.slice(0, 5)) + "</th><td>" + escapeHtml(formatUsd(s.open)) + "</td><td>" + escapeHtml(formatUsd(s.high)) + "</td><td>" + escapeHtml(formatUsd(s.low)) + "</td><td>" + escapeHtml(formatUsd(s.close)) + "</td></tr>";
      }
      if (s.high === null) tableRows += '<tr><th scope="row">' + escapeHtml(s.utcLabel.slice(0, 5)) + '</th><td colspan="4">No candle recorded</td></tr>';
      if (s.index === 0 || s.index === 3 || s.index === 6 || s.index === 9 || s.index === 11) {
        candles += '<text class="axis-label" x="' + cx.toFixed(1) + '" y="' + (CHART_H - 7) + '" text-anchor="middle" font-size="11" font-family="var(--font-mono)" fill="var(--chart-axis)">+' + s.offsetMin + "m</text>";
      }
      var slotLabel = s.high !== null
        ? s.utcLabel + " \u2014 Open " + formatUsd(s.open) + ", High " + formatUsd(s.high) + ", Low " + formatUsd(s.low) + ", Close " + formatUsd(s.close)
        : s.utcLabel + " \u2014 No candle recorded (not interpolated)";
      hits += '<rect class="candle-slot-hit" tabindex="0" role="button" aria-label="' + escapeHtml(slotLabel) + '" data-chart="' + escapeHtml(chartId) + '" data-slot="' + s.index + '" data-cx="' + cx.toFixed(1) + '" x="' + sx.toFixed(1) + '" y="' + PAD_T + '" width="' + SLOT_W.toFixed(1) + '" height="' + PLOT_H + '"/>';
    });
    // Both pills stay inside the plot and never share a band (finding QA v4 #1).
    var PILL_H = 16;
    var PEAK_PILL_W = 110;
    var CLAIM_PILL_W = 98;
    var CLAIM_PILL_X = CHART_W - PAD_R - CLAIM_PILL_W;
    var threshY = yFor(thresholdUsd);
    var threshPillY = Math.max(PAD_T, Math.min(PAD_T + PLOT_H - PILL_H, threshY + 4));
    if (peakX !== null && peakY !== null) {
      peakPillX = Math.max(PAD_L + 2, Math.min(CHART_W - PAD_R - PEAK_PILL_W, peakX - PEAK_PILL_W / 2));
      peakPillY = Math.max(3, peakY - 23);
      var sameBand = peakPillY < threshPillY + PILL_H + 2 && threshPillY < peakPillY + PILL_H + 2;
      var sameColumn = peakPillX < CLAIM_PILL_X + CLAIM_PILL_W && CLAIM_PILL_X < peakPillX + PEAK_PILL_W;
      if (sameBand && sameColumn) {
        var leftX = CLAIM_PILL_X - PEAK_PILL_W - 4;
        if (leftX >= PAD_L + 2 && peakPillX + PEAK_PILL_W > leftX && peakPillX < CLAIM_PILL_X + CLAIM_PILL_W) {
          peakPillX = leftX;
        } else {
          peakPillY = Math.max(3, threshPillY - PILL_H - 4);
        }
      }
      peakMarker = '<g class="peak-marker">' +
        '<circle cx="' + peakX.toFixed(1) + '" cy="' + peakY.toFixed(1) + '" r="6" fill="var(--chart-peak-bg)" opacity="0.28"/>' +
        '<circle cx="' + peakX.toFixed(1) + '" cy="' + peakY.toFixed(1) + '" r="3.2" fill="var(--chart-peak-bg)"/>' +
        '<rect x="' + peakPillX.toFixed(1) + '" y="' + peakPillY.toFixed(1) + '" width="' + PEAK_PILL_W + '" height="' + PILL_H + '" rx="4" fill="var(--chart-peak-bg)"/>' +
        '<text x="' + (peakPillX + PEAK_PILL_W / 2).toFixed(1) + '" y="' + (peakPillY + 11.2).toFixed(1) + '" text-anchor="middle" font-size="10" font-weight="700" font-family="var(--font-mono)" fill="var(--chart-peak-ink)">Peak ' + escapeHtml(formatUsd(peakHigh)) + "</text></g>";
    }
    var thresholdLayer = '<g class="threshold-layer">' +
      '<line x1="' + PAD_L + '" y1="' + threshY.toFixed(1) + '" x2="' + (CHART_W - PAD_R) + '" y2="' + threshY.toFixed(1) + '" stroke="var(--chart-threshold)" stroke-width="1.5" stroke-dasharray="5 4"/>' +
      '<rect x="' + CLAIM_PILL_X + '" y="' + threshPillY.toFixed(1) + '" width="' + CLAIM_PILL_W + '" height="' + PILL_H + '" rx="4" fill="var(--chart-threshold-pill)"/>' +
      '<text x="' + (CLAIM_PILL_X + CLAIM_PILL_W / 2) + '" y="' + (threshPillY + 11.2).toFixed(1) + '" text-anchor="middle" font-size="9.5" font-weight="700" font-family="var(--font-mono)" fill="var(--chart-threshold-ink)">Claim ' + escapeHtml(formatUsd(thresholdUsd)) + "</text></g>";
    var id = escapeHtml(chartId);
    var overlay = '<line id="' + id + '-crosshair" class="svg-crosshair" x1="0" y1="' + PAD_T + '" x2="0" y2="' + (PAD_T + PLOT_H) + '" stroke="var(--chart-crosshair)" stroke-width="1.2" stroke-dasharray="3 3"/>' +
      '<g id="' + id + '-tooltip" class="svg-tooltip" aria-hidden="true" transform="translate(0,0)">' +
      '<rect x="0" y="0" width="182" height="60" rx="6" fill="var(--chart-tooltip-bg)" stroke="var(--chart-tooltip-border)" stroke-width="1.2"/>' +
      '<text id="' + id + '-tt-t1" x="9" y="15" font-size="10" font-weight="700" font-family="var(--font-mono)" fill="var(--chart-axis)"></text>' +
      '<text id="' + id + '-tt-t2" x="9" y="29" font-size="9.5" font-family="var(--font-mono)" fill="var(--ink)"></text>' +
      '<text id="' + id + '-tt-t3" x="9" y="41" font-size="9.5" font-family="var(--font-mono)" fill="var(--ink)"></text>' +
      '<text id="' + id + '-tt-t4" x="9" y="53" font-size="8.2" font-family="var(--font-mono)" fill="var(--ink)"></text></g>';
    var peakSlot = slots.filter(function (s) { return s.isPeak; })[0] || slots[0];
    activeCharts[chartId] = { slots: slots, thresholdUsd: thresholdUsd, selected: peakSlot ? peakSlot.index : 0 };
    return '<div class="chart-shell">' +
      '<div class="chart-topbar"><div class="chart-legend">' +
      '<span class="cl-item"><span class="cl-swatch"></span>' + escapeHtml(COPY.chartLegendUp) + "</span>" +
      '<span class="cl-item"><span class="cl-swatch sw-bear"></span>' + escapeHtml(COPY.chartLegendDown) + "</span>" +
      '<span class="cl-item"><span class="cl-swatch sw-thresh"></span>' + escapeHtml(COPY.chartLegendThreshold) + "</span></div></div>" +
      '<div class="chart-readout" aria-live="polite" id="' + id + '-readout">' + readoutHtml(peakSlot, thresholdUsd, true) + "</div>" +
      '<svg class="ohlc-svg" viewBox="0 0 ' + CHART_W + " " + CHART_H + '" role="group" aria-label="' + escapeHtml(ariaLabel) + '">' +
      grid + '<line x1="' + PAD_L + '" y1="' + (PAD_T + PLOT_H) + '" x2="' + (CHART_W - PAD_R) + '" y2="' + (PAD_T + PLOT_H) + '" stroke="var(--border-strong)" stroke-width="1"/>' +
      candles + thresholdLayer + peakMarker + overlay + hits + "</svg>" +
      '<div class="chart-tools" data-tools="' + id + '">' +
      '<button class="btn" type="button" data-step="-1" aria-label="' + escapeHtml(COPY.chartPrevAria) + '">' + escapeHtml(COPY.chartPrev) + "</button>" +
      '<button class="btn" type="button" data-step="1" aria-label="' + escapeHtml(COPY.chartNextAria) + '">' + escapeHtml(COPY.chartNext) + "</button></div>" +
      '<details class="ohlc-table"><summary>' + escapeHtml(COPY.chartTableSummary) + "</summary>" +
      '<table><caption class="sr-only">' + escapeHtml(COPY.chartTableCaption) + "</caption>" +
      '<thead><tr><th scope="col">UTC</th><th scope="col">Open</th><th scope="col">High</th><th scope="col">Low</th><th scope="col">Close</th></tr></thead>' +
      "<tbody>" + tableRows + "</tbody></table></details></div>";
  }

  /** Hover/focus/keys: only SVG attributes and classes change (no inline styles). */
  function bindChartTooltips() {
    Array.prototype.forEach.call(reportSurface.querySelectorAll(".candle-slot-hit"), function (rect) {
      var chartId = rect.getAttribute("data-chart");
      var slotIdx = Number(rect.getAttribute("data-slot"));
      var cx = Number(rect.getAttribute("data-cx"));
      function show() {
        var info = activeCharts[chartId];
        if (!info) return;
        var slot = info.slots[slotIdx];
        info.selected = slotIdx;
        var readout = document.getElementById(chartId + "-readout");
        if (readout) readout.innerHTML = readoutHtml(slot, info.thresholdUsd, false);
        var cross = document.getElementById(chartId + "-crosshair");
        if (cross) {
          cross.setAttribute("x1", String(cx));
          cross.setAttribute("x2", String(cx));
          cross.classList.add("is-visible");
        }
        var tt = document.getElementById(chartId + "-tooltip");
        if (!tt) return;
        tt.setAttribute("transform", "translate(" + (cx > 256 ? cx - 190 : cx + 8).toFixed(1) + ",28)");
        var t1 = document.getElementById(chartId + "-tt-t1");
        var t2 = document.getElementById(chartId + "-tt-t2");
        var t3 = document.getElementById(chartId + "-tt-t3");
        var t4 = document.getElementById(chartId + "-tt-t4");
        if (slot && slot.high !== null) {
          t1.textContent = slot.utcLabel + " (+" + slot.offsetMin + "m)";
          t2.textContent = "O " + formatUsd(slot.open) + "  H " + formatUsd(slot.high);
          t3.textContent = "L " + formatUsd(slot.low) + "  C " + formatUsd(slot.close);
          t4.textContent = "Vol " + formatCompactUsd(slot.volumeUsd) + " / " + diffPct(slot.high, info.thresholdUsd).text;
        } else {
          t1.textContent = slot.utcLabel + " (+" + slot.offsetMin + "m)";
          t2.textContent = "No candle recorded";
          t3.textContent = "Empty slot omitted";
          t4.textContent = "No gap-filling applied";
        }
        tt.classList.add("is-visible");
      }
      function hide() {
        var cross = document.getElementById(chartId + "-crosshair");
        var tt = document.getElementById(chartId + "-tooltip");
        if (cross) cross.classList.remove("is-visible");
        if (tt) tt.classList.remove("is-visible");
      }
      rect.addEventListener("mouseenter", show);
      rect.addEventListener("focus", show);
      rect.addEventListener("click", show);
      rect.addEventListener("mouseleave", hide);
      rect.addEventListener("blur", hide);
      rect.addEventListener("keydown", function (event) {
        if (event.key === "Escape") hide();
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          show();
        }
      });
    });
    Array.prototype.forEach.call(reportSurface.querySelectorAll(".chart-tools button"), function (button) {
      button.addEventListener("click", function () {
        var id = button.parentElement.getAttribute("data-tools");
        var info = activeCharts[id];
        if (!info) return;
        var peak = info.slots.findIndex(function (slot) { return slot.isPeak; });
        var current = Number.isInteger(info.selected) ? info.selected : Math.max(0, peak);
        var index = Math.min(11, Math.max(0, current + Number(button.getAttribute("data-step"))));
        var target = reportSurface.querySelector('[data-chart="' + id + '"][data-slot="' + index + '"]');
        if (target) target.dispatchEvent(new Event("click"));
      });
    });
  }

  /* ---------- evidence report ---------- */

  var reportStartUtc = null;

  function programLabel(program) {
    if (program === "spl-token") return "SPL Token";
    if (program === "spl-token-2022") return "Token-2022";
    return "Unknown program";
  }

  function poolOutcomeText(pool, thresholdUsd) {
    if (pool.outcome === "error") return "Source fetch failed (excluded from evaluation)";
    if (pool.outcome !== "ok") return "Insufficient candles (" + pool.candleCount + "/12 valid; min 3 required)";
    if (pool.thresholdReached) {
      return pool.highestHighUsd !== null && Math.abs(pool.highestHighUsd - thresholdUsd) < 1e-12 ? "Met threshold (exact match)" : "Met threshold";
    }
    return "Below threshold";
  }

  function buildSummaryText(data, meta) {
    var evaluable = data.pools.filter(function (p) { return p.outcome === "ok"; });
    var met = evaluable.filter(function (p) { return p.thresholdReached === true; });
    var poolLines = data.pools.map(function (p, i) {
      var highPart = p.outcome === "error" ? "High: unavailable" : "High: " + formatUsd(p.highestHighUsd) + " at " + formatUtcShort(p.highestHighAtUtc);
      var dexText = cleanText(p.dex, 32, "unknown");
      var pairText = cleanText(p.name, 64, cleanText(p.address, 44, "unknown pool"));
      return (i + 1) + ". " + dexText + " (" + pairText + "): " + highPart + " | " + p.candleCount + "/12 valid candles | Reserve: n/a | " + poolOutcomeText(p, data.thresholdUsd);
    });
    var decimals = data.mintVerification.decimals === null ? "decimals unknown" : data.mintVerification.decimals + " decimals";
    var attribution = data.attribution || { text: COPY.attributionText, url: ATTRIBUTION_URL };
    return [
      "Price Claim Replay: Evidence Summary",
      "Verdict: " + meta.title + " (" + met.length + " of " + evaluable.length + " evaluable pools reached threshold)",
      "Mint: " + data.mint + " (" + programLabel(data.mintVerification.tokenProgram) + ", " + decimals + ")",
      "Window (UTC): " + data.startUtc + " to " + data.endUtc + " (60m closed window, 5m USD candles)",
      "Claimed threshold: " + formatUsd(data.thresholdUsd),
      "",
      "Sampled pools (ordered by reserve_in_usd at observation time):",
    ].concat(poolLines.length ? poolLines : ["- No eligible pools were sampled for this mint and window."]).concat([
      "",
      "Verification metadata:",
      "- Observed at: " + data.observedAtUtc,
      "- Solana RPC slot: " + Number(data.rpcSlot).toLocaleString("en-US") + " (finalized)",
      "- Explorer: https://explorer.solana.com/address/" + data.mint,
      "- Scope note: Applies only to sampled pools during this UTC hour. Candles show observed historical prices without guaranteeing execution price or full-market proof.",
      "- Attribution: " + attribution.text + " (" + attribution.url + ")",
    ]).join("\n");
  }

  /** HTML copy of the summary: identical text, but the attribution is a link. */
  function buildSummaryHtml(data, meta, summaryText) {
    var attribution = data.attribution || { text: COPY.attributionText, url: ATTRIBUTION_URL };
    var line = "Attribution: " + attribution.text + " (" + attribution.url + ")";
    var linked = 'Attribution: <a href="' + escapeHtml(safeUrl(attribution.url)) + '">' + escapeHtml(attribution.text) + "</a> (" + escapeHtml(attribution.url) + ")";
    return escapeHtml(summaryText).replace(escapeHtml(line), function () { return linked; });
  }

  function poolTag(pool, thresholdUsd, status) {
    if (pool.outcome === "error") return '<span class="tag tag-none">Data unavailable (' + escapeHtml(pool.errorCode) + ")</span>";
    if (pool.outcome !== "ok") return '<span class="tag tag-limited">Too few records (' + pool.candleCount + "/3 min)</span>";
    if (pool.thresholdReached) {
      var cls = status === "observed_single_pool" ? "tag-single" : "tag-multi";
      return '<span class="tag ' + cls + '">Reached the price</span>';
    }
    return '<span class="tag tag-none">Below the price</span>';
  }

  function sourceListHtml(data) {
    var items = [];
    var seen = {};
    (data.sources || []).forEach(function (s) {
      var label = null;
      var url = null;
      if (s.name === "solana_rpc" && s.ok && s.url) {
        label = "Solana Explorer: mint account (finalized)";
        url = s.url;
      } else if (s.name === "coingecko_pools" || s.name === "coingecko_ohlcv") {
        label = "CoinGecko Onchain API: Solana pools and 5-minute OHLCV";
        url = ATTRIBUTION_URL;
      } else if (s.name === "geckoterminal_pools" || s.name === "geckoterminal_ohlcv") {
        label = "GeckoTerminal public API: Solana pools and 5-minute OHLCV";
        url = "https://www.geckoterminal.com/solana";
      }
      if (!label || seen[label]) return;
      seen[label] = true;
      items.push('<li><a href="' + escapeHtml(url) + '" target="_blank" rel="noopener noreferrer">' + escapeHtml(label) + '</a> <span class="mono section-meta">(' + escapeHtml(s.name) + ", HTTP " + escapeHtml(s.status === null ? "n/a" : s.status) + ")</span></li>");
    });
    return '<ul class="sources-list">' + items.join("") + "</ul>";
  }

  /** One pool: its chart, a short context line, and the details behind a disclosure. */
  function renderPoolBlock(pool, index, data, meta, badgeHtml) {
    var chartId = "pool-chart-" + index;
    var poolName = escapeHtml(cleanText(pool.dex, 32, "unknown")) + " (" + escapeHtml(cleanText(pool.name, 64, cleanText(pool.address, 44, "unknown pool"))) + ")";
    var detail;
    if (pool.outcome === "error") {
      detail = '<div class="pool-error-box"><strong>Excluded from threshold evaluation:</strong> the candle fetch returned <code>' + escapeHtml(pool.errorCode) + "</code>. Other sampled pools are still shown transparently.</div>";
    } else {
      var d = diffPct(pool.highestHighUsd, data.thresholdUsd);
      detail =
        '<div class="metrics-4">' +
        '<div class="metric-card"><div class="metric-label">Observed high (USD)</div><div class="metric-value mono">' + escapeHtml(formatUsd(pool.highestHighUsd)) + '</div><div class="metric-sub ' + (d.tone === "neg" ? "delta-neg" : "delta-pos") + '">' + escapeHtml(d.text) + "</div></div>" +
        '<div class="metric-card"><div class="metric-label">Peak candle (UTC)</div><div class="metric-value mono">' + escapeHtml(formatUtcShort(pool.highestHighAtUtc)) + '</div><div class="metric-sub">5-minute interval start</div></div>' +
        '<div class="metric-card"><div class="metric-label">Valid 5m candles</div><div class="metric-value mono">' + pool.candleCount + ' / 12</div><div class="metric-sub">' + (pool.candleCount >= 3 ? "Meets 3-candle rule" : "Below 3-candle minimum") + "</div></div>" +
        '<div class="metric-card"><div class="metric-label">Reserve at fetch</div><div class="metric-value mono">n/a</div><div class="metric-sub">Selects sample only</div></div>' +
        "</div>";
    }
    var plot = pool.outcome === "ok" ? renderCandleSvg(pool, data.thresholdUsd, chartId) : "";
    return '<p class="pool-context"><strong>' + poolName + "</strong> <span>Pool " + (index + 1) + " of " + data.pools.length + "</span>" + badgeHtml + "</p>" +
      plot +
      '<details class="pool-details technical-details"><summary>' + escapeHtml(COPY.poolDetails) + "</summary>" +
      "<p>" + escapeHtml(COPY.poolAddress) + ' <span class="mono">' + escapeHtml(pool.address) + "</span></p>" +
      detail +
      '<div class="pool-footer"><a href="' + escapeHtml(pool.poolUrl) + '" target="_blank" rel="noopener noreferrer">' + escapeHtml(COPY.openPoolLink) + "</a></div>" +
      "</details>";
  }

  function renderEvidenceReport(data) {
    activeCharts = {};
    reportSurface.setAttribute("aria-busy", "false");
    reportStartUtc = data.startUtc;
    var meta = VERDICTS[data.status] || VERDICTS.limited_evidence;
    var evaluable = data.pools.filter(function (p) { return p.outcome === "ok"; });
    var met = evaluable.filter(function (p) { return p.thresholdReached === true; });
    var bestHigh = null;
    evaluable.forEach(function (p) {
      if (p.highestHighUsd !== null && (bestHigh === null || p.highestHighUsd > bestHigh)) bestHigh = p.highestHighUsd;
    });
    var bestDiff = diffPct(bestHigh, data.thresholdUsd);
    var summaryText = buildSummaryText(data, meta);
    var summaryHtml = buildSummaryHtml(data, meta, summaryText);
    var attribution = data.attribution || { text: COPY.attributionText, url: ATTRIBUTION_URL };

    var warningsHtml = data.warnings && data.warnings.length
      ? '<div class="warnings-box" role="status"><strong>' + escapeHtml(COPY.warningsTitle) + "</strong><ul>" +
        data.warnings.map(function (w) { return "<li>" + escapeHtml(warningText(w)) + "</li>"; }).filter(function (li) { return li !== "<li></li>"; }).join("") + "</ul></div>"
      : "";

    var featuredIndex = -1;
    data.pools.forEach(function (p, i) { if (featuredIndex < 0 && p.outcome === "ok" && p.highestHighUsd === bestHigh) featuredIndex = i; });
    if (featuredIndex < 0) featuredIndex = 0;

    var featuredHtml = "";
    var othersHtml = "";
    data.pools.forEach(function (p, i) {
      var badge = poolTag(p, data.thresholdUsd, data.status);
      if (i === featuredIndex) {
        featuredHtml = '<article class="pool-card">' + renderPoolBlock(p, i, data, meta, badge) + "</article>";
      } else {
        var title = escapeHtml(cleanText(p.dex, 32, "unknown")) + " (" + escapeHtml(cleanText(p.name, 64, cleanText(p.address, 44, "unknown pool"))) + ")";
        othersHtml += '<details class="extra-pool" data-pool="' + i + '"><summary><span class="extra-pool-title">' + title + "</span> " + badge + "</summary>" + renderPoolBlock(p, i, data, meta, "") + "</details>";
      }
    });
    if (data.pools.length === 0) featuredHtml = '<p class="no-pools-note">' + escapeHtml(COPY.noPoolsNote) + "</p>";

    reportSurface.innerHTML =
      '<div class="evidence-grid">' +
      '<div class="verdict-pane verdict-' + escapeHtml(meta.tone) + '">' +
      '<div class="verdict-emblem">' + VERDICT_ICONS[meta.tone] + "</div>" +
      '<h2 class="verdict-title">' + escapeHtml(meta.title) + "</h2>" +
      '<p class="verdict-summary">' + escapeHtml(meta.summary) + "</p>" +
      '<div class="verdict-kpi-group">' +
      '<div class="verdict-kpi"><span class="verdict-kpi-label">' + escapeHtml(COPY.kpiClaim) + '</span><strong class="verdict-kpi-val">' + escapeHtml(formatUsd(data.thresholdUsd)) + "</strong></div>" +
      '<div class="verdict-kpi"><span class="verdict-kpi-label">' + escapeHtml(COPY.kpiHighest) + '</span><strong class="verdict-kpi-val">' + escapeHtml(formatUsd(bestHigh)) + "</strong></div>" +
      "</div>" +
      '<p class="verdict-scope">' + escapeHtml(COPY.scopeNote) + "</p>" +
      '<div class="report-actions">' +
      '<button type="button" class="btn btn-secondary" id="copy-summary-btn">' + escapeHtml(COPY.copyBtn) + "</button>" +
      '<button type="button" class="btn btn-quiet" id="toggle-preview-btn" aria-controls="summary-preview" aria-expanded="false">' + escapeHtml(COPY.previewCopyBtn) + "</button>" +
      '<span class="copy-feedback" id="copy-feedback" role="status"></span>' +
      "</div></div>" +
      '<section class="chart-pane" aria-labelledby="pools-heading">' +
      '<h3 id="pools-heading" class="section-title">' + escapeHtml(COPY.chartTitle) + "</h3>" +
      '<p class="chart-explainer">' + escapeHtml(COPY.chartExplainer) + "</p>" +
      featuredHtml +
      "</section></div>" +
      '<pre id="summary-preview" class="summary-preview hidden">' + summaryHtml + "</pre>" +
      (othersHtml ? '<details class="other-pools technical-details"><summary>' + escapeHtml(COPY.otherPools) + "</summary>" + othersHtml + "</details>" : "") +
      '<details class="technical-details evidence-details"><summary>' + escapeHtml(COPY.technicalDetails) + "</summary>" +
      '<p class="method-note">' + escapeHtml(COPY.technicalScope) + "</p>" +
      '<p class="method-note">' + met.length + " of " + evaluable.length + " evaluable pools met the threshold. Highest observed price change: " + escapeHtml(bestDiff.text) + ".</p>" +
      '<p class="method-note">' + escapeHtml(COPY.technicalPools) + "</p>" +
      warningsHtml +
      '<section class="report-section" aria-labelledby="mint-sec-title">' +
      '<div class="section-head"><h3 id="mint-sec-title" class="section-title">' + escapeHtml(COPY.mintSectionTitle) + '</h3><a href="' + escapeHtml(data.mintVerification.explorerUrl) + '" target="_blank" rel="noopener noreferrer">' + escapeHtml(COPY.explorerLink) + "</a></div>" +
      '<div class="mint-bar"><span class="mint-code mono">' + escapeHtml(data.mint) + '</span><button type="button" class="btn btn-secondary" id="copy-mint-btn">' + escapeHtml(COPY.copyMintBtn) + "</button></div>" +
      '<div class="metrics-3">' +
      '<div class="metric-card"><div class="metric-label">Program owner</div><div class="metric-value">' + escapeHtml(programLabel(data.mintVerification.tokenProgram)) + "</div></div>" +
      '<div class="metric-card"><div class="metric-label">Decimals</div><div class="metric-value mono">' + escapeHtml(data.mintVerification.decimals === null ? "n/a" : data.mintVerification.decimals) + "</div></div>" +
      '<div class="metric-card"><div class="metric-label">RPC slot (finalized)</div><div class="metric-value mono">' + escapeHtml(Number(data.rpcSlot).toLocaleString("en-US")) + "</div></div>" +
      "</div></section>" +
      '<section class="report-section" aria-labelledby="params-sec-title">' +
      '<div class="section-head"><h3 id="params-sec-title" class="section-title">' + escapeHtml(COPY.paramsSectionTitle) + '</h3><span class="section-meta">Closed [start, end)</span></div>' +
      '<div class="metrics-3">' +
      '<div class="metric-card"><div class="metric-label">Closed 60m window (UTC)</div><div class="metric-value mono">' + escapeHtml(formatWindow(data.startUtc, data.endUtc)) + "</div></div>" +
      '<div class="metric-card"><div class="metric-label">Claimed threshold</div><div class="metric-value mono">' + escapeHtml(formatUsd(data.thresholdUsd)) + "</div></div>" +
      '<div class="metric-card"><div class="metric-label">Observed at (UTC)</div><div class="metric-value mono">' + escapeHtml(formatUtcSeconds(data.observedAtUtc)) + "</div></div>" +
      "</div></section>" +
      '<section class="report-section" aria-labelledby="sources-sec-title">' +
      '<div class="section-head"><h3 id="sources-sec-title" class="section-title">' + escapeHtml(COPY.sourcesTitle) + "</h3></div>" +
      sourceListHtml(data) +
      '<p class="method-note">' + escapeHtml(data.method) + "</p>" +
      '<div class="attribution-card"><span>' + escapeHtml(COPY.attributionLead) + "</span>" +
      '<a class="attribution-link" href="' + escapeHtml(safeUrl(attribution.url)) + '" target="_blank" rel="noopener noreferrer">' + escapeHtml(attribution.text || COPY.attributionText) + "</a></div>" +
      "</section></details>";

    var copySummaryBtn = document.getElementById("copy-summary-btn");
    var togglePreviewBtn = document.getElementById("toggle-preview-btn");
    var copyPreviewBox = document.getElementById("summary-preview");
    var copyFeedback = document.getElementById("copy-feedback");
    var copyMintBtn = document.getElementById("copy-mint-btn");

    copySummaryBtn.addEventListener("click", function () {
      copyToClipboard(summaryText, summaryHtml, function () {
        copySummaryBtn.textContent = COPY.copiedBtn;
        if (copyFeedback) copyFeedback.textContent = COPY.copyFeedback;
        announce("Summary copied to clipboard, including CoinGecko API attribution.");
        window.setTimeout(function () {
          copySummaryBtn.textContent = COPY.copyBtn;
          if (copyFeedback) copyFeedback.textContent = "";
        }, 2400);
      }, function () {
        copyPreviewBox.classList.remove("hidden");
        togglePreviewBtn.setAttribute("aria-expanded", "true");
        togglePreviewBtn.textContent = COPY.hideCopyBtn;
        if (copyFeedback) copyFeedback.textContent = COPY.copyFallback;
      });
    });

    togglePreviewBtn.addEventListener("click", function () {
      var isHidden = copyPreviewBox.classList.toggle("hidden");
      togglePreviewBtn.setAttribute("aria-expanded", String(!isHidden));
      togglePreviewBtn.textContent = isHidden ? COPY.previewCopyBtn : COPY.hideCopyBtn;
    });

    copyMintBtn.addEventListener("click", function () {
      copyToClipboard(data.mint, null, function () {
        copyMintBtn.textContent = COPY.copiedBtn;
        announce("Solana mint address copied.");
        window.setTimeout(function () {
          copyMintBtn.textContent = COPY.copyMintBtn;
        }, 1800);
      }, function () {
        copyMintBtn.textContent = "Copy unavailable";
      });
    });

    bindChartTooltips();
    announce("Report ready: " + meta.title + ".");
  }

  /* ---------- error states ---------- */

  function renderErrorState(code, title, body, details, primaryActionLabel, onPrimaryAction, errorCode) {
    activeCharts = {};
    reportSurface.setAttribute("aria-busy", "false");
    var detailsHtml = details && details.length
      ? '<ul class="error-details">' + details.map(function (d) { return "<li>" + escapeHtml(d) + "</li>"; }).join("") + "</ul>"
      : "";
    reportSurface.innerHTML =
      '<div class="error-surface" role="alert" data-error-code="' + escapeHtml(errorCode || String(code)) + '">' +
      '<h2>' + escapeHtml(title) + "</h2>" +
      '<p>' + escapeHtml(body) + "</p>" +
      detailsHtml +
      '<div class="error-actions">' +
      '<button type="button" class="btn btn-primary" id="err-primary-btn">' + escapeHtml(primaryActionLabel) + "</button>" +
      '<button type="button" class="btn btn-secondary" id="err-example-btn">' + escapeHtml(COPY.errorExampleBtn) + "</button>" +
      "</div>" +
      '<details class="technical-details"><summary>' + escapeHtml(COPY.errorDetails) + "</summary>" +
      "<p>HTTP " + escapeHtml(code) + (errorCode ? " / " + escapeHtml(errorCode) : "") + "</p></details>" +
      "</div>";
    document.getElementById("err-primary-btn").addEventListener("click", onPrimaryAction);
    document.getElementById("err-example-btn").addEventListener("click", function () {
      loadExample(EXAMPLES[0].key);
    });
    announce("Error " + code + ": " + title);
  }

  function renderApiError(status, payload) {
    var err = (payload && payload.error) || {};
    var details = [];
    if (err.details) {
      Object.keys(err.details).forEach(function (k) {
        details.push(err.details[k]);
        showFieldError(k, err.details[k]);
      });
    }
    var retry = function () {
      submitClaim();
    };
    if (status === 400) {
      renderErrorState(400, "Check the highlighted fields", errorText(err.code), details, COPY.backToFormBtn, function () {
        formErrorSummary.focus();
      }, err.code);
      return;
    }
    if (status === 404) {
      renderErrorState(404, "Token address not found", errorText(err.code), ["Check that you pasted the token’s own Solana address."], COPY.editMintBtn, function () {
        mintInput.focus();
        mintInput.select();
      }, err.code);
      return;
    }
    if (status === 429) {
      var wait = err.retryAfterSec ? "Wait " + err.retryAfterSec + " seconds before trying again." : "Wait a moment and try again.";
      renderErrorState(429, "Wait a moment and try again", errorText(err.code) + " " + wait, [], COPY.retryBtn, retry, err.code);
      return;
    }
    if (status === 503) {
      renderErrorState(503, "Price data is temporarily unavailable", errorText(err.code), ["Try again in a moment, or load a saved example."], COPY.retryBtn, retry, err.code);
      return;
    }
    renderErrorState(status, "The check could not be completed", "Please try again.", [], COPY.retryBtn, retry, err.code);
  }

  /* ---------- clipboard ---------- */

  /**
   * Copy the summary. When the Clipboard API accepts HTML the source link travels with the text;
   * otherwise the plain text is copied, and a blocked clipboard reveals the selectable preview.
   */
  function copyToClipboard(text, html, onSuccess, onFailure) {
    var fail = function () {
      fallbackCopy(text, onSuccess, onFailure);
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      if (html && navigator.clipboard.write && typeof window.ClipboardItem === "function") {
        navigator.clipboard
          .write([new window.ClipboardItem({
            "text/plain": new Blob([text], { type: "text/plain" }),
            "text/html": new Blob(["<pre>" + html + "</pre>"], { type: "text/html" }),
          })])
          .then(onSuccess)
          .catch(function () {
            navigator.clipboard.writeText(text).then(onSuccess).catch(fail);
          });
        return;
      }
      navigator.clipboard.writeText(text).then(onSuccess).catch(fail);
      return;
    }
    fail();
  }

  function fallbackCopy(text, onSuccess, onFailure) {
    var ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.className = "clipboard-proxy";
    document.body.appendChild(ta);
    ta.select();
    var copied = false;
    try {
      copied = document.execCommand("copy");
    } catch (err) {
      copied = false;
    } finally {
      document.body.removeChild(ta);
    }
    if (copied) onSuccess();
    else if (onFailure) onFailure();
  }

  /* ---------- request flow ---------- */

  function submitClaim() {
    clearTimers();
    var errors = validateForm();
    if (errors.length > 0) {
      renderClientErrors(errors);
      return;
    }
    clearFormErrors();
    var mint = mintInput.value.trim();
    var start = dateInput.value + "T" + hourInput.value + ":" + minuteInput.value + ":00Z";
    var threshold = thresholdInput.value.trim();
    var serial = ++requestSerial;
    renderLoadingState();
    var qs = new URLSearchParams({ mint: mint, start: start, thresholdUsd: threshold });
    fetch("/api/claims?" + qs.toString(), { headers: { accept: "application/json" } })
      .then(function (res) {
        return res.json().then(function (body) {
          return { status: res.status, body: body };
        });
      })
      .then(function (result) {
        if (serial !== requestSerial) return;
        if (result.status === 200) {
          renderEvidenceReport(result.body);
        } else {
          renderApiError(result.status, result.body);
        }
      })
      .catch(function () {
        if (serial !== requestSerial) return;
        renderErrorState(503, "Price data is temporarily unavailable", errorText("NETWORK"), [], COPY.retryBtn, submitClaim, "NETWORK");
      });
  }

  function loadExample(key) {
    var entry = EXAMPLES.filter(function (e) { return e.key === key; })[0];
    if (!entry) return;
    clearTimers();
    setExampleActive(key);
    applyForm(entry);
    renderLoadingState();
    setExampleBusy(key, true);
    var serial = ++requestSerial;
    fetch("/api/examples?key=" + encodeURIComponent(key), { headers: { accept: "application/json" } })
      .then(function (res) {
        return res.json().then(function (body) {
          return { status: res.status, body: body };
        });
      })
      .then(function (result) {
        setExampleBusy(key, false);
        if (serial !== requestSerial) return;
        if (result.status === 200 && result.body.result) {
          renderEvidenceReport(result.body.result);
        } else if (result.status === 200 && result.body.error) {
          // Finding QA-2: raw server messages are not used; error codes are mapped on the client.
          renderApiError(result.body.error.status || 503, { error: { code: result.body.error.code } });
        } else if (result.body && result.body.error) {
          renderApiError(result.status, result.body);
        } else {
          renderErrorState(503, "Price data is temporarily unavailable", errorText("UPSTREAM_UNAVAILABLE"), [], COPY.retryBtn, function () { loadExample(key); }, "EXAMPLE");
        }
      })
      .catch(function () {
        setExampleBusy(key, false);
        if (serial !== requestSerial) return;
        renderErrorState(503, "Price data is temporarily unavailable", errorText("NETWORK"), [], COPY.retryBtn, function () { loadExample(key); }, "NETWORK");
      });
  }

  function resetForm() {
    clearTimers();
    requestSerial += 1;
    clearFormErrors();
    mintInput.value = "";
    dateInput.value = "";
    hourInput.value = "14";
    minuteInput.value = "15";
    thresholdInput.value = "";
    updateWindowPreview();
    setExampleActive("");
    renderEmptyState();
  }

  /* ---------- inisialisasi ---------- */

  applyTheme(readStoredTheme() || document.documentElement.getAttribute("data-theme") || "dark");

  claimForm.addEventListener("submit", function (event) {
    event.preventDefault();
    submitClaim();
  });

  resetBtn.addEventListener("click", resetForm);

  [dateInput, hourInput, minuteInput].forEach(function (el) {
    el.addEventListener("change", updateWindowPreview);
  });

  exampleBtns.forEach(function (btn) {
    btn.addEventListener("click", function () {
      loadExample(btn.getAttribute("data-example"));
    });
  });

  updateWindowPreview();

  /* ---------- review mode (?review=...) ---------- */

  if (DATA.review) {
    var bootReview = function () {
      var state = DATA.review;
      var fixture = DATA.reviewFixture;
      if (state === "empty") {
        renderEmptyState();
        return;
      }
      if (state === "loading") {
        renderLoadingState();
        return;
      }
      if (fixture) {
        applyForm({ mint: fixture.mint, start: fixture.startUtc, thresholdUsd: fixture.thresholdUsd });
        renderEvidenceReport(fixture);
        return;
      }
      if (state === "error_400") {
        renderClientErrors([
          { field: "mint", message: "Paste a valid Solana token address (32 to 44 characters)." },
          { field: "start", message: "Choose the date and start time in UTC." },
          { field: "thresholdUsd", message: "Enter a price above zero, such as 0.0008." },
        ]);
        return;
      }
      if (state === "error_404") {
        renderErrorState(404, "Token address not found", errorText("MINT_NOT_FOUND"), ["Check that you pasted the token’s own Solana address."], COPY.editMintBtn, function () { mintInput.focus(); mintInput.select(); }, "MINT_NOT_FOUND");
        return;
      }
      if (state === "error_429") {
        renderErrorState(429, "Wait a moment and try again", errorText("RATE_LIMITED") + " Wait 18 seconds before trying again.", [], COPY.retryBtn, function () { submitClaim(); }, "RATE_LIMITED");
        return;
      }
      renderErrorState(503, "Price data is temporarily unavailable", errorText("UPSTREAM_UNAVAILABLE"), ["Try again in a moment, or load a saved example."], COPY.retryBtn, function () { submitClaim(); }, "UPSTREAM_UNAVAILABLE");
    };
    window.setTimeout(bootReview, 0);
  }
})();
