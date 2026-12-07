import assert from "node:assert/strict";
import test from "node:test";
import { AppError } from "../errors.js";
import { MAX_LOOKBACK_MS, isInWindow, validateClaimsQuery, WINDOW_MS } from "../lib/validate.js";
import { MINT, START_MS } from "./fixtures.js";

const NOW = START_MS + WINDOW_MS + 1000;
const START = "2026-12-05T13:00:00Z";

function codes(fn: () => unknown): Record<string, string> {
  try {
    fn();
  } catch (err) {
    assert.ok(err instanceof AppError);
    assert.equal(err.code, "VALIDATION_ERROR");
    assert.equal(err.status, 400);
    return err.details ?? {};
  }
  assert.fail("Harus melempar AppError");
}

test("accepts valid parameters", () => {

  const q = validateClaimsQuery({ mint: MINT, start: START, thresholdUsd: "150.25" }, { now: NOW });
  assert.equal(q.mint, MINT);
  assert.equal(q.startMs, START_MS);
  assert.equal(q.endMs, START_MS + WINDOW_MS);
  assert.equal(q.thresholdUsd, 150.25);
});

test("menolak mint salah (bukan base58 / kosong)", () => {
  assert.ok(codes(() => validateClaimsQuery({ mint: "0OIl", start: START, thresholdUsd: "1" }, { now: NOW })).mint);
  assert.ok(codes(() => validateClaimsQuery({ start: START, thresholdUsd: "1" }, { now: NOW })).mint);
});

test("menolak start yang tidak sejajar 5 menit", () => {
  const d = codes(() => validateClaimsQuery({ mint: MINT, start: "2026-12-05T13:02:00Z", thresholdUsd: "1" }, { now: NOW }));
  assert.match(d.start ?? "", /5-minute UTC step/);
});

test("menolak jendela yang belum selesai", () => {
  const d = codes(() => validateClaimsQuery({ mint: MINT, start: START, thresholdUsd: "1" }, { now: START_MS + WINDOW_MS - 1 }));
  assert.match(d.start ?? "", /must already be complete/);
});

test("menolak data lebih tua dari 30 hari", () => {
  const old = new Date(START_MS - MAX_LOOKBACK_MS - 5 * 60 * 1000).toISOString().replace(".000Z", "Z");
  const d = codes(() => validateClaimsQuery({ mint: MINT, start: old, thresholdUsd: "1" }, { now: NOW }));
  assert.match(d.start ?? "", /last 30 days/);
});

test("menolak start tanpa Z atau format ISO", () => {
  assert.ok(codes(() => validateClaimsQuery({ mint: MINT, start: "2026-12-05T13:00:00+07:00", thresholdUsd: "1" }, { now: NOW })).start);
  assert.ok(codes(() => validateClaimsQuery({ mint: MINT, start: "kemarin", thresholdUsd: "1" }, { now: NOW })).start);
});

test("menolak threshold nol, negatif, notasi ilmiah, desimal berlebih", () => {
  for (const t of ["0", "-1", "1e3", "1.1234567890123", "abc", ""]) {
    assert.ok(
      codes(() => validateClaimsQuery({ mint: MINT, start: START, thresholdUsd: t }, { now: NOW })).thresholdUsd,
      `harus menolak ${t}`,
    );
  }
});

test("menolak threshold terlalu panjang / Infinity (temuan #6)", () => {
  for (const t of ["9".repeat(400), "1" + "0".repeat(400), "9".repeat(33), "0." + "0".repeat(12) + "1"]) {
    assert.ok(
      codes(() => validateClaimsQuery({ mint: MINT, start: START, thresholdUsd: t }, { now: NOW })).thresholdUsd,
      `harus menolak ${t.slice(0, 20)}...`,
    );
  }
  // A large but still reasonable number is accepted.
  const q = validateClaimsQuery({ mint: MINT, start: START, thresholdUsd: "999999999999999.123456789012" }, { now: NOW });
  assert.equal(q.thresholdUsd, 999999999999999.1);
});

test("menolak tanggal yang bergeser diam-diam seperti 31 Feb (temuan #6)", () => {
  const d = codes(() => validateClaimsQuery({ mint: MINT, start: "2026-02-31T00:00:00Z", thresholdUsd: "1" }, { now: NOW }));
  assert.match(d.start ?? "", /Invalid date/);
  const d2 = codes(() => validateClaimsQuery({ mint: MINT, start: "2026-04-31T13:00:00Z", thresholdUsd: "1" }, { now: NOW }));
  assert.match(d2.start ?? "", /Invalid date/);
  // 29 Feb in a leap year stays valid.

  const ok = validateClaimsQuery({ mint: MINT, start: "2028-02-29T13:00:00Z", thresholdUsd: "1" }, { now: Date.parse("2028-03-01T00:00:00Z") });
  assert.equal(ok.startMs, Date.parse("2028-02-29T13:00:00Z"));
});

test("mengumpulkan beberapa error sekaligus", () => {
  const d = codes(() => validateClaimsQuery({}, { now: NOW }));
  assert.deepEqual(Object.keys(d).sort(), ["mint", "start", "thresholdUsd"]);
});

test("isInWindow: awal inklusif, akhir eksklusif", () => {
  assert.equal(isInWindow(START_MS / 1000, START_MS, START_MS + WINDOW_MS), true);
  assert.equal(isInWindow((START_MS + WINDOW_MS) / 1000, START_MS, START_MS + WINDOW_MS), false);
  assert.equal(isInWindow(START_MS / 1000 - 300, START_MS, START_MS + WINDOW_MS), false);
});
