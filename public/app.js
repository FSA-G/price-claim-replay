/**
 * Price Claim Replay client script (vanilla JS, no dependencies).
 *
 * - Form validation before calling GET /api/claims.
 * - States: loading, the 4 verdict results, errors 400/404/429/503.
 * - Copy evidence summary (with CoinGecko attribution) and preview the text.
 * - Twelve-slot candle chart per pool from the contract's (timestamp, high) candles.
 * - Every dynamic string is escaped before it reaches innerHTML.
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

  /** English warning text per contract code (finding QA-2). */
  var WARNING_TEXT = {
    NO_ELIGIBLE_POOLS: "No pool for this mint was created before the window start, so the sample is empty.",
    FEWER_THAN_THREE_POOLS: "Only {n} related pools met the time eligibility rule; up to 3 pools are sampled.",
    POOL_FETCH_FAILED: "One sampled pool failed to return candles; it is excluded from the threshold count (see the pool card).",
  };

  /** English error message per API code; raw server messages are never shown. */
  var ERROR_TEXT = {
    VALIDATION_ERROR: "The request could not be processed because one or more input parameters failed validation.",
    MINT_NOT_FOUND: "No SPL Token or Token-2022 mint account was found for this address on Solana mainnet.",
    RATE_LIMITED: "The public request limit for Price Claim Replay has been reached.",
    UPSTREAM_UNAVAILABLE: "Solana RPC mint verification or initial pool sampling could not be completed right now.",
    INTERNAL: "The verification could not be completed because of a server error.",
    NETWORK: "The app server could not be reached. Check that it is running and try again.",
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
      '<p class="form-alert-title">Fix ' + errors.length + " input " + (errors.length === 1 ? "issue" : "issues") + " before replaying</p>" +
      "<ul>" + errors.map(function (e) { return "<li>" + escapeHtml(e.message) + "</li>"; }).join("") + "</ul>";
    formErrorSummary.classList.remove("hidden");
    formErrorSummary.focus();
    renderErrorState(400, "Check your claim parameters", "Fix the highlighted fields on the left to run a valid 60-minute UTC price replay.", errors.map(function (e) { return e.message; }), COPY.backToFormBtn, function () {
      formErrorSummary.focus();
    }, 400);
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

  /* ---------- keadaan kosong & muat ---------- */

  function stepsHtml() {
    return (COPY.emptySteps || []).map(function (s) {
      return '<div class="step-item"><h3 class="step-title">' + escapeHtml(s[0]) + '</h3><p class="step-desc">' + escapeHtml(s[1]) + "</p></div>";
    }).join("");
  }

  function renderEmptyState() {
    reportSurface.setAttribute("aria-busy", "false");
    reportSurface.innerHTML =
      '<div class="empty-state">' +
      '<h2 class="empty-heading">' + escapeHtml(COPY.emptyHeading) + "</h2>" +
      '<p class="empty-lead">' + escapeHtml(COPY.emptyLead) + "</p>" +
      '<div class="steps-grid">' + stepsHtml() + "</div>" +
      '<p class="empty-footer-note">' + escapeHtml(COPY.emptyFooterNote) + "</p>" +
      "</div>";
    announce("Showing empty state. Choose a curated example or enter claim parameters.");
  }

  function skeletonBlock() {
    return (
      '<div class="skeleton-block" aria-hidden="true">' +
      '<div class="skeleton-line short"></div>' +
      '<div class="skeleton-line med"></div>' +
      '<div class="skeleton-line last"></div>' +
      "</div>"
    );
  }

  function renderLoadingState(mintText) {
    reportSurface.setAttribute("aria-busy", "true");
    var safeMint = mintText ? truncateAddress(mintText) : "mint account";
    reportSurface.innerHTML =
      '<div class="loading-header">' +
      '<div class="spinner" aria-hidden="true"></div>' +
      "<div>" +
      '<h2 class="panel-title">' + escapeHtml(COPY.loadingHeading) + "</h2>" +
      '<p class="panel-subtitle">Verifying <span class="mono">' + escapeHtml(safeMint) + "</span> against Solana RPC and the configured pool data source.</p>" +
      "</div></div>" +
      '<ol class="loading-steps">' +
      (COPY.loadingSteps || []).map(function (s, i) {
        return '<li class="loading-step' + (i === 0 ? " loading-step-active" : "") + '">' + escapeHtml(s) + "</li>";
      }).join("") +
      "</ol>" +
      skeletonBlock() + skeletonBlock() + skeletonBlock();
    announce("Loading price claim replay.");
  }

  /** Advance the loading-step highlight while the request runs. */
  function advanceLoadingSteps() {
    var steps = reportSurface.querySelectorAll(".loading-step");
    var i = 0;
    var timer = window.setInterval(function () {
      if (!document.body.contains(reportSurface) || steps.length === 0) {
        window.clearInterval(timer);
        return;
      }
      i = Math.min(i + 1, steps.length - 1);
      steps.forEach(function (el, idx) {
        el.classList.toggle("loading-step-active", idx === i);
      });
    }, 2500);
    loadingTimers.push(timer);
  }

  /* ---------- grafik ---------- */

  function buildSlots(pool, startUtc) {
    var startMs = Date.parse(startUtc);
    var byIndex = {};
    (pool.candles || []).forEach(function (c) {
      var idx = Math.floor((c.timestampSec * 1000 - startMs) / SLOT_MS);
      if (idx >= 0 && idx < 12) byIndex[idx] = c;
    });
    var peakTs = null;
    var peakHigh = -Infinity;
    (pool.candles || []).forEach(function (c) {
      if (c.high > peakHigh) {
        peakHigh = c.high;
        peakTs = c.timestampSec;
      }
    });
    var slots = [];
    for (var i = 0; i < 12; i += 1) {
      var c = byIndex[i];
      slots.push({
        index: i,
        highUsd: c ? c.high : null,
        isPeak: c ? c.timestampSec === peakTs : false,
      });
    }
    return slots;
  }

  function renderCandleSvg(pool, thresholdUsd, tone) {
    var slots = buildSlots(pool, reportStartUtc);
    var values = slots.filter(function (s) { return s.highUsd !== null; }).map(function (s) { return s.highUsd; });
    var ariaLabel = pool.dex + " 12 five-minute candle slots: " + pool.candleCount + " active candles, peak " + formatUsd(pool.highestHighUsd) + " compared to threshold " + formatUsd(thresholdUsd) + ".";
    if (values.length === 0) {
      return '<svg class="candle-svg" viewBox="0 0 360 84" role="img" aria-label="' + escapeHtml(ariaLabel) + '"><text x="180" y="46" text-anchor="middle" font-size="11" font-family="var(--font-mono)" fill="var(--ink-muted)">No active candles</text></svg>';
    }
    var candidates = values.concat([thresholdUsd]);
    var maxVal = Math.max.apply(null, candidates) * 1.08;
    var minVal = Math.min.apply(null, candidates) * 0.92;
    var span = Math.max(maxVal - minVal, 1e-12);
    var WIDTH = 360;
    var HEIGHT = 84;
    var PAD_TOP = 10;
    var PAD_BOTTOM = 22;
    var plotH = HEIGHT - PAD_TOP - PAD_BOTTOM;
    var slotW = WIDTH / 12;
    var baseY = PAD_TOP + plotH;
    function yFor(v) {
      return PAD_TOP + plotH - ((v - minVal) / span) * plotH;
    }
    var metColor = tone === "single" ? "var(--chart-bar-single)" : "var(--chart-bar-met)";
    var bars = "";
    var peakLabel = "";
    slots.forEach(function (slot) {
      var x = (slot.index * slotW + 5).toFixed(1);
      var barW = (slotW - 10).toFixed(1);
      if (slot.highUsd === null) {
        bars += '<rect x="' + x + '" y="' + (baseY - 3).toFixed(1) + '" width="' + barW + '" height="3" rx="1" fill="var(--chart-bar-empty)" />';
      } else {
        var topY = yFor(slot.highUsd);
        var barH = Math.max(4, baseY - topY);
        var fill = slot.highUsd >= thresholdUsd ? metColor : "var(--chart-bar-below)";
        bars += '<rect x="' + x + '" y="' + topY.toFixed(1) + '" width="' + barW + '" height="' + barH.toFixed(1) + '" rx="2" fill="' + fill + '" />';
        if (slot.isPeak) {
          var cx = (slot.index * slotW + slotW / 2).toFixed(1);
          bars += '<circle cx="' + cx + '" cy="' + (topY - 3.5).toFixed(1) + '" r="2.8" fill="' + fill + '" />';
          peakLabel = '<text class="peak-label" x="' + cx + '" y="' + (topY - 8).toFixed(1) + '" text-anchor="middle" fill="var(--ink-secondary)">Peak</text>';
        }
      }
      if (slot.index === 0 || slot.index === 5 || slot.index === 11) {
        var lx = (slot.index * slotW + slotW / 2).toFixed(1);
        bars += '<text x="' + lx + '" y="' + (HEIGHT - 5) + '" text-anchor="middle" font-size="9" font-family="var(--font-mono)" fill="var(--ink-muted)">+' + slot.index * 5 + "m</text>";
      }
    });
    var threshY = yFor(thresholdUsd).toFixed(1);
    return (
      '<svg class="candle-svg" viewBox="0 0 ' + WIDTH + " " + HEIGHT + '" role="img" aria-label="' + escapeHtml(ariaLabel) + '">' +
      '<line x1="0" y1="' + baseY + '" x2="' + WIDTH + '" y2="' + baseY + '" stroke="var(--chart-grid)" stroke-width="1" />' +
      bars + peakLabel +
      '<line x1="0" y1="' + threshY + '" x2="' + WIDTH + '" y2="' + threshY + '" stroke="var(--chart-threshold)" stroke-width="1.25" stroke-dasharray="4 3" />' +
      "</svg>"
    );
  }

  /* ---------- laporan bukti ---------- */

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

  function poolTag(pool, thresholdUsd, status) {
    if (pool.outcome === "error") return '<span class="tag tag-error">Source fetch failed</span>';
    if (pool.outcome !== "ok") return '<span class="tag tag-limited">Insufficient candles (' + pool.candleCount + "/3 min)</span>";
    if (pool.thresholdReached) {
      var exact = pool.highestHighUsd !== null && Math.abs(pool.highestHighUsd - thresholdUsd) < 1e-12;
      var cls = status === "observed_single_pool" ? "tag-single" : "tag-multi";
      return '<span class="tag ' + cls + '">' + (exact ? "Met threshold (exact match)" : "Met threshold") + "</span>";
    }
    return '<span class="tag tag-none">Below threshold</span>';
  }

  function diffText(pool, thresholdUsd) {
    if (pool.outcome === "error" || pool.highestHighUsd === null) return "N/A";
    var pct = ((pool.highestHighUsd - thresholdUsd) / thresholdUsd) * 100;
    if (Math.abs(pct) < 1e-9) return "0.00% (exact match)";
    return (pct > 0 ? "+" : "") + pct.toFixed(2) + "% vs threshold";
  }

  function renderPoolCard(pool, index, data, tone) {
    var failed = pool.outcome === "error";
    var body = failed
      ? '<div class="pool-error-note">Candle request failed for this pool after the sample was formed. This pool is excluded from threshold counts and triggers Limited evidence.</div>'
      : '<div class="pool-metrics">' +
        '<div class="metric-box"><div class="metric-label">Observed high (USD)</div><div class="metric-value metric-value-lg">' + formatUsd(pool.highestHighUsd) + '</div><div class="metric-sub">' + escapeHtml(diffText(pool, data.thresholdUsd)) + "</div></div>" +
        '<div class="metric-box"><div class="metric-label">Peak candle (UTC)</div><div class="metric-value">' + escapeHtml(formatUtcShort(pool.highestHighAtUtc)) + '</div><div class="metric-sub">5-minute interval start</div></div>' +
        '<div class="metric-box"><div class="metric-label">Valid 5m candles</div><div class="metric-value">' + pool.candleCount + ' / 12</div><div class="metric-sub">' + (pool.outcome === "ok" ? "Meets 3-candle MVP rule" : "Below 3-candle minimum") + "</div></div>" +
        '<div class="metric-box"><div class="metric-label">Reserve at fetch</div><div class="metric-value">n/a</div><div class="metric-sub">Selects sample only</div></div>' +
        "</div>" +
        '<div class="candle-strip"><div class="candle-strip-head"><span>12 five-minute slots (empty slots not interpolated)</span><span class="mono">Dashed line: ' + formatUsd(data.thresholdUsd) + "</span></div>" +
        renderCandleSvg(pool, data.thresholdUsd, tone) +
        "</div>";

    return (
      '<article class="pool-card ' + (failed ? "pool-card-failed" : "") + '">' +
      '<div class="pool-header"><div class="pool-title-wrap">' +
      '<div class="pool-rank">Sampled pool #' + (index + 1) + "</div>" +
      '<h4 class="pool-name">' + escapeHtml(cleanText(pool.dex, 32, "unknown")) + " (" + escapeHtml(cleanText(pool.name, 64, cleanText(pool.address, 44, "unknown pool"))) + ")</h4>" +
      '<p class="pool-subline mono">' + escapeHtml(pool.address) + "</p>" +
      "</div>" + poolTag(pool, data.thresholdUsd, data.status) + "</div>" +
      body +
      '<div class="pool-footer"><span>Pool address: <span class="mono">' + escapeHtml(truncateAddress(pool.address)) + "</span></span>" +
      '<a href="' + escapeHtml(pool.poolUrl) + '" target="_blank" rel="noopener noreferrer">' + escapeHtml(COPY.openPoolLink) + "</a></div>" +
      "</article>"
    );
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
        url = "https://www.coingecko.com/en/api";
      } else if (s.name === "geckoterminal_pools" || s.name === "geckoterminal_ohlcv") {
        label = "GeckoTerminal public API: Solana pools and 5-minute OHLCV";
        url = "https://www.geckoterminal.com/solana";
      }
      if (!label || seen[label]) return;
      seen[label] = true;
      items.push('<li><a href="' + escapeHtml(url) + '" target="_blank" rel="noopener noreferrer">' + escapeHtml(label) + "</a> <span class=\"source-meta\">(" + escapeHtml(s.name) + ", HTTP " + escapeHtml(s.status === null ? "n/a" : s.status) + ")</span></li>");
    });
    return '<ul class="sources-group">' + items.join("") + "</ul>";
  }

  function renderEvidenceReport(data) {
    reportSurface.setAttribute("aria-busy", "false");
    reportStartUtc = data.startUtc;
    var meta = VERDICTS[data.status] || VERDICTS.limited_evidence;
    var evaluable = data.pools.filter(function (p) { return p.outcome === "ok"; });
    var met = evaluable.filter(function (p) { return p.thresholdReached === true; });
    var summaryText = buildSummaryText(data, meta);
    var attribution = data.attribution || { text: COPY.attributionText, url: ATTRIBUTION_URL };

    var warningsHtml = data.warnings && data.warnings.length
      ? '<div class="warnings-box" role="status"><strong>' + escapeHtml(COPY.warningsTitle) + "</strong><ul>" +
        data.warnings.map(function (w) { return "<li>" + escapeHtml(warningText(w)) + "</li>"; }).filter(function (li) { return li !== "<li></li>"; }).join("") + "</ul></div>"
      : "";

    var poolsHtml = data.pools.length
      ? data.pools.map(function (p, i) { return renderPoolCard(p, i, data, meta.tone); }).join("")
      : '<p class="no-pools-note">' + escapeHtml(COPY.noPoolsNote) + "</p>";

    var iconMap = {
      multi: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6L9 17l-5-5"/><path d="M22 10l-8.5 8.5L11 16"/></svg>',
      single: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 8v5"/><path d="M12 16h.01"/></svg>',
      none: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M8 12h8"/></svg>',
      limited: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><path d="M12 9v4"/><path d="M12 17h.01"/></svg>',
    };

    reportSurface.innerHTML =
      '<div class="verdict-banner verdict-' + escapeHtml(meta.tone) + '">' +
      '<div class="verdict-head"><div class="verdict-title-row">' + iconMap[meta.tone] + '<h2 class="verdict-title">' + escapeHtml(meta.title) + "</h2></div>" +
      '<span class="verdict-count">' + escapeHtml(met.length + " of " + evaluable.length + " evaluable pools met threshold") + "</span></div>" +
      '<p class="verdict-summary">' + escapeHtml(meta.summary) + "</p>" +
      '<p class="verdict-caveat">' + escapeHtml(COPY.scopeDisclaimer) + "</p>" +
      "</div>" +
      warningsHtml +
      '<div class="report-actions">' +
      '<button type="button" class="btn btn-primary" id="copy-summary-btn"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>' + escapeHtml(COPY.copyBtn) + "</button>" +
      '<button type="button" class="btn btn-secondary" id="toggle-preview-btn" aria-expanded="false" aria-controls="copy-preview-box">' + escapeHtml(COPY.previewCopyBtn) + "</button>" +
      "</div>" +
      '<div id="copy-preview-box" class="copy-preview hidden"><p class="copy-preview-label">' + escapeHtml(COPY.copyPreviewLabel) + '</p><pre id="copy-preview-pre">' + escapeHtml(summaryText) + "</pre></div>" +

      '<section class="section-divider" aria-labelledby="mint-id-heading"><div class="section-head">' +
      '<h3 id="mint-id-heading" class="section-title">' + escapeHtml(COPY.mintSectionTitle) + "</h3>" +
      '<a href="' + escapeHtml(data.mintVerification.explorerUrl) + '" target="_blank" rel="noopener noreferrer">' + escapeHtml(COPY.explorerLink) + "</a></div>" +
      '<div class="mint-address-row"><span class="mint-code">' + escapeHtml(data.mint) + '</span><button type="button" class="btn btn-secondary btn-small" id="copy-mint-btn">' + escapeHtml(COPY.copyMintBtn) + "</button></div>" +
      '<div class="meta-grid">' +
      '<div class="meta-cell"><div class="meta-key">Program owner</div><div class="meta-val">' + escapeHtml(programLabel(data.mintVerification.tokenProgram)) + "</div></div>" +
      '<div class="meta-cell"><div class="meta-key">Decimals</div><div class="meta-val mono">' + escapeHtml(data.mintVerification.decimals === null ? "n/a" : data.mintVerification.decimals) + "</div></div>" +
      '<div class="meta-cell"><div class="meta-key">RPC slot (finalized)</div><div class="meta-val mono">' + escapeHtml(Number(data.rpcSlot).toLocaleString("en-US")) + "</div></div>" +
      "</div></section>" +

      '<section class="section-divider" aria-labelledby="params-heading"><div class="section-head">' +
      '<h3 id="params-heading" class="section-title">' + escapeHtml(COPY.paramsSectionTitle) + "</h3></div>" +
      '<div class="meta-grid">' +
      '<div class="meta-cell"><div class="meta-key">Closed 60m window (UTC)</div><div class="meta-val mono">' + escapeHtml(formatWindow(data.startUtc, data.endUtc)) + "</div></div>" +
      '<div class="meta-cell"><div class="meta-key">Claimed threshold</div><div class="meta-val mono">' + escapeHtml(formatUsd(data.thresholdUsd)) + "</div></div>" +
      '<div class="meta-cell"><div class="meta-key">Observed at (UTC)</div><div class="meta-val mono">' + escapeHtml(formatUtcSeconds(data.observedAtUtc)) + "</div></div>" +
      "</div></section>" +

      '<section class="section-divider" aria-labelledby="pools-heading"><div class="section-head">' +
      '<h3 id="pools-heading" class="section-title">' + escapeHtml(COPY.poolsSectionTitle) + " (" + data.pools.length + ")</h3>" +
      '<p class="section-note">' + escapeHtml(COPY.poolsSectionNote) + "</p></div>" +
      '<div class="pool-list">' + poolsHtml + "</div></section>" +

      '<section class="section-divider" aria-labelledby="sources-heading"><div class="section-head">' +
      '<h3 id="sources-heading" class="section-title">' + escapeHtml(COPY.sourcesTitle) + "</h3></div>" +
      sourceListHtml(data) +
      '<p class="method-text">' + escapeHtml(COPY.methodSummary) + "</p></section>" +

      '<div class="attribution-bar"><span class="attribution-text">Pool and 5-minute OHLCV candle source</span>' +
      '<a class="attribution-link" href="' + escapeHtml(attribution.url || ATTRIBUTION_URL) + '" target="_blank" rel="noopener noreferrer">' + escapeHtml(attribution.text || COPY.attributionText) + "</a></div>";

    var copySummaryBtn = document.getElementById("copy-summary-btn");
    var togglePreviewBtn = document.getElementById("toggle-preview-btn");
    var copyPreviewBox = document.getElementById("copy-preview-box");
    var copyMintBtn = document.getElementById("copy-mint-btn");

    copySummaryBtn.addEventListener("click", function () {
      copyToClipboard(summaryText, function () {
        copySummaryBtn.textContent = COPY.copiedBtn;
        announce("Evidence summary copied to clipboard, including CoinGecko API attribution.");
        window.setTimeout(function () {
          if (copySummaryBtn) copySummaryBtn.innerHTML = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>' + escapeHtml(COPY.copyBtn);
        }, 2200);
      });
    });

    togglePreviewBtn.addEventListener("click", function () {
      var isHidden = copyPreviewBox.classList.toggle("hidden");
      togglePreviewBtn.setAttribute("aria-expanded", String(!isHidden));
      togglePreviewBtn.textContent = isHidden ? COPY.previewCopyBtn : COPY.hideCopyBtn;
    });

    copyMintBtn.addEventListener("click", function () {
      copyToClipboard(data.mint, function () {
        copyMintBtn.textContent = COPY.copiedMintBtn;
        announce("Solana mint address copied.");
        window.setTimeout(function () {
          copyMintBtn.textContent = COPY.copyMintBtn;
        }, 1800);
      });
    });

    announce("Evidence report ready: " + meta.title + ".");
  }

  /* ---------- keadaan error ---------- */

  function renderErrorState(code, title, body, details, primaryActionLabel, onPrimaryAction, errorCode) {
    reportSurface.setAttribute("aria-busy", "false");
    var detailsHtml = details && details.length
      ? '<ul class="error-details">' + details.map(function (d) { return "<li>" + escapeHtml(d) + "</li>"; }).join("") + "</ul>"
      : "";
    reportSurface.innerHTML =
      '<div class="error-card" role="alert" data-error-code="' + escapeHtml(errorCode || String(code)) + '">' +
      '<span class="error-code">HTTP ' + escapeHtml(code) + "</span>" +
      '<h2 class="error-title">' + escapeHtml(title) + "</h2>" +
      '<p class="error-body">' + escapeHtml(body) + "</p>" +
      detailsHtml +
      '<div class="error-actions">' +
      '<button type="button" class="btn btn-primary" id="err-primary-btn">' + escapeHtml(primaryActionLabel) + "</button>" +
      '<button type="button" class="btn btn-secondary" id="err-example-btn">' + escapeHtml(COPY.errorExampleBtn) + "</button>" +
      "</div></div>";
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
    var editMint = function () {
      mintInput.focus();
      mintInput.select();
    };
    if (status === 400) {
      renderErrorState(400, "Check your claim parameters", errorText(err.code, "The request could not be processed because one or more input parameters failed validation."), details, COPY.backToFormBtn, function () {
        formErrorSummary.focus();
      }, err.code);
      return;
    }
    if (status === 404) {
      renderErrorState(404, "Solana token mint not found", errorText(err.code, ERROR_TEXT.MINT_NOT_FOUND), ["Verify the Base58 mint address (not a pool address or wallet address) and try again."], COPY.editMintBtn, editMint, err.code);
      return;
    }
    if (status === 429) {
      var wait = err.retryAfterSec ? "Try again in about " + err.retryAfterSec + " seconds." : "Wait a few seconds before trying again.";
      renderErrorState(429, "Too many requests right now", errorText(err.code, ERROR_TEXT.RATE_LIMITED) + " " + wait, ["Successful responses are cached for 5 minutes per parameter set to conserve API quota."], COPY.retryBtn, retry, err.code);
      return;
    }
    if (status === 503) {
      renderErrorState(503, "Verification source temporarily unavailable", errorText(err.code, ERROR_TEXT.UPSTREAM_UNAVAILABLE) + " Raw vendor details are withheld.", ["Retry in a moment, or inspect a timestamped curated example while upstream services recover."], COPY.retryBtn, retry, err.code);
      return;
    }
    renderErrorState(status, "Request failed", "The verification could not be completed. Please try again.", [], COPY.retryBtn, retry, err.code);
  }

  /* ---------- clipboard ---------- */

  function copyToClipboard(text, onSuccess) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(onSuccess).catch(function () {
        fallbackCopy(text, onSuccess);
      });
    } else {
      fallbackCopy(text, onSuccess);
    }
  }

  function fallbackCopy(text, onSuccess) {
    var ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    try {
      document.execCommand("copy");
      onSuccess();
    } finally {
      document.body.removeChild(ta);
    }
  }

  /* ---------- alur permintaan ---------- */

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
    renderLoadingState(mint);
    advanceLoadingSteps();
    var qs = new URLSearchParams({ mint: mint, start: start, thresholdUsd: threshold });
    fetch("/api/claims?" + qs.toString(), { headers: { accept: "application/json" } })
      .then(function (res) {
        return res.json().then(function (body) {
          return { status: res.status, body: body };
        });
      })
      .then(function (result) {
        if (serial !== requestSerial) return;
        clearTimers();
        if (result.status === 200) {
          renderEvidenceReport(result.body);
        } else {
          renderApiError(result.status, result.body);
        }
      })
      .catch(function () {
        if (serial !== requestSerial) return;
        clearTimers();
        renderErrorState(503, "Verification source temporarily unavailable", "The app server could not be reached. Check that it is running and try again.", [], COPY.retryBtn, submitClaim, "NETWORK");
      });
  }

  function loadExample(key) {
    var entry = EXAMPLES.filter(function (e) { return e.key === key; })[0];
    if (!entry) return;
    clearTimers();
    setExampleActive(key);
    applyForm(entry);
    renderLoadingState(entry.mint);
    advanceLoadingSteps();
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
        clearTimers();
        if (result.status === 200 && result.body.result) {
          renderEvidenceReport(result.body.result);
        } else if (result.status === 200 && result.body.error) {
          // Finding QA-2: raw server messages are not used; error codes are mapped on the client.
          renderApiError(result.body.error.status || 503, { error: { code: result.body.error.code } });
        } else if (result.body && result.body.error) {
          renderApiError(result.status, result.body);
        } else {
          renderErrorState(503, "Verification source temporarily unavailable", "The curated example could not be replayed right now.", [], COPY.retryBtn, function () { loadExample(key); }, "EXAMPLE");
        }
      })
      .catch(function () {
        setExampleBusy(key, false);
        if (serial !== requestSerial) return;
        clearTimers();
        renderErrorState(503, "Verification source temporarily unavailable", "The app server could not be reached. Check that it is running and try again.", [], COPY.retryBtn, function () { loadExample(key); }, "NETWORK");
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

  /* ---------- mode review keadaan (?review=...) ---------- */

  if (DATA.review) {
    var bootReview = function () {
      var state = DATA.review;
      var fixture = DATA.reviewFixture;
      if (state === "empty") {
        renderEmptyState();
        return;
      }
      if (state === "loading") {
        var first = DATA.examples[0];
        if (first) applyForm(first);
        renderLoadingState(first ? first.mint : "");
        advanceLoadingSteps();
        return;
      }
      if (fixture) {
        applyForm({ mint: fixture.mint, start: fixture.startUtc, thresholdUsd: fixture.thresholdUsd });
        renderEvidenceReport(fixture);
        return;
      }
      if (state === "error_400") {
        renderClientErrors([
          { field: "mint", message: "Enter a valid Solana Base58 mint address (32 to 44 characters)." },
          { field: "start", message: "Historical inputs are limited to the last 30 days." },
          { field: "thresholdUsd", message: "Enter a positive USD price threshold (e.g. 0.00420)." },
        ]);
        return;
      }
      if (state === "error_404") {
        renderErrorState(404, "Solana token mint not found", "No SPL Token or Token-2022 mint account was found for this address on Solana mainnet.", ["Verify the Base58 mint address (not a pool address or wallet address) and try again."], COPY.editMintBtn, function () { mintInput.focus(); mintInput.select(); }, "MINT_NOT_FOUND");
        return;
      }
      if (state === "error_429") {
        renderErrorState(429, "Too many requests right now", "The public request limit for Price Claim Replay has been reached. Wait a few seconds before trying again.", ["Successful responses are cached for 5 minutes per parameter set to conserve API quota."], COPY.retryBtn, function () { submitClaim(); }, "RATE_LIMITED");
        return;
      }
      renderErrorState(503, "Verification source temporarily unavailable", "Solana RPC mint verification or initial pool sampling could not be completed right now. Raw vendor details are withheld.", ["Retry in a moment, or inspect a timestamped curated example while upstream services recover."], COPY.retryBtn, function () { submitClaim(); }, "UPSTREAM_UNAVAILABLE");
    };
    // Keep the empty skeleton visible briefly so the layout does not jump.

    window.setTimeout(bootReview, 0);
  }
})();
