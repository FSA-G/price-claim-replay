import assert from "node:assert/strict";
import test from "node:test";
import {
  decideVerdict,
  failedPoolResult,
  selectPools,
  summarizePool,
} from "../lib/evidence.js";
import { candle, END_MS, POOL_A, POOL_B, POOL_C, START_MS, pool } from "./fixtures.js";

const S = START_MS / 1000;
const step = 300;

test("selectPools: urut reserve menurun, pemutus seri alamat, maks 3", () => {
  const pools = [
    pool(POOL_A, 100),
    pool(POOL_B, 300),
    pool(POOL_C, 200),
    pool("7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU", 50),
  ];
  const selected = selectPools(pools, START_MS);
  assert.equal(selected.length, 3);
  assert.deepEqual(selected.map((p) => p.address), [POOL_B, POOL_C, POOL_A]);
});

test("selectPools: buang pool tanpa relasi mint dan pool dibuat setelah jendela", () => {
  const unrelated = { ...pool(POOL_A, 500), requestedMintSide: null as null };
  const later = pool(POOL_B, 400, new Date(START_MS + 60_000).toISOString());
  const ok = pool(POOL_C, 100);
  const selected = selectPools([unrelated, later, ok], START_MS);
  assert.deepEqual(selected.map((p) => p.address), [POOL_C]);
});

test("summarizePool: pool dengan <3 candle valid = insufficient_coverage", () => {
  const candles = [candle(S, 10), candle(S + step, 20)];
  const r = summarizePool(pool(POOL_A, 1), candles, START_MS, END_MS, 15);
  assert.equal(r.outcome, "insufficient_coverage");
  assert.equal(r.candleCount, 2);
  assert.equal(r.highestHighUsd, 20);
  assert.equal(r.thresholdReached, null);
});

test("summarizePool: candle tanpa volume (0) tidak dihitung; candle di luar jendela dibuang", () => {
  const candles = [
    candle(S - step, 999), // sebelum jendela
    candle(S, 10, 0), // volume nol
    candle(S + step, 11),
    candle(S + 2 * step, 12),
    candle(END_MS / 1000, 999), // akhir eksklusif
  ];
  const r = summarizePool(pool(POOL_A, 1), candles, START_MS, END_MS, 100);
  assert.equal(r.candleCount, 2);
  assert.equal(r.outcome, "insufficient_coverage");
});

test("summarizePool: high persis sama dengan ambang dihitung mencapai", () => {
  const candles = [candle(S, 10), candle(S + step, 25), candle(S + 2 * step, 12)];
  const r = summarizePool(pool(POOL_A, 1), candles, START_MS, END_MS, 25);
  assert.equal(r.outcome, "ok");
  assert.equal(r.thresholdReached, true);
  assert.equal(r.highestHighUsd, 25);
  assert.equal(r.highestHighAtUtc, new Date((S + step) * 1000).toISOString());
  assert.equal(r.candles.length, 3);
});

test("decideVerdict: dua pool mencapai = multi", () => {
  const a = summarizePool(pool(POOL_A, 2), [candle(S, 30), candle(S + step, 30), candle(S + 2 * step, 30)], START_MS, END_MS, 25);
  const b = summarizePool(pool(POOL_B, 1), [candle(S, 26), candle(S + step, 20), candle(S + 2 * step, 20)], START_MS, END_MS, 25);
  assert.deepEqual(decideVerdict([a, b], 2), { status: "observed_multi_pool", limitedReason: null });
});

test("decideVerdict: satu pool mencapai = single", () => {
  const a = summarizePool(pool(POOL_A, 2), [candle(S, 30), candle(S + step, 30), candle(S + 2 * step, 30)], START_MS, END_MS, 25);
  const b = summarizePool(pool(POOL_B, 1), [candle(S, 24), candle(S + step, 20), candle(S + 2 * step, 20)], START_MS, END_MS, 25);
  assert.deepEqual(decideVerdict([a, b], 2), { status: "observed_single_pool", limitedReason: null });
});

test("decideVerdict: nol pool mencapai = not_observed_in_sample", () => {
  const a = summarizePool(pool(POOL_A, 2), [candle(S, 10), candle(S + step, 10), candle(S + 2 * step, 10)], START_MS, END_MS, 25);
  const b = summarizePool(pool(POOL_B, 1), [candle(S, 11), candle(S + step, 11), candle(S + 2 * step, 11)], START_MS, END_MS, 25);
  assert.deepEqual(decideVerdict([a, b], 2), { status: "not_observed_in_sample", limitedReason: null });
});

test("decideVerdict: kurang dari dua pool = limited_evidence", () => {
  const a = summarizePool(pool(POOL_A, 2), [candle(S, 99), candle(S + step, 99), candle(S + 2 * step, 99)], START_MS, END_MS, 25);
  assert.deepEqual(decideVerdict([a], 1), { status: "limited_evidence", limitedReason: "fewer_than_two_pools" });
});

test("decideVerdict: data tidak lengkap di satu pool = limited_evidence", () => {
  const a = summarizePool(pool(POOL_A, 2), [candle(S, 99), candle(S + step, 99), candle(S + 2 * step, 99)], START_MS, END_MS, 25);
  const b = summarizePool(pool(POOL_B, 1), [candle(S, 99)], START_MS, END_MS, 25);
  assert.deepEqual(decideVerdict([a, b], 2), { status: "limited_evidence", limitedReason: "partial_pool_failure" });
});

test("decideVerdict: kegagalan upstream setelah sampel = limited_evidence", () => {
  const a = summarizePool(pool(POOL_A, 2), [candle(S, 99), candle(S + step, 99), candle(S + 2 * step, 99)], START_MS, END_MS, 25);
  const failed = failedPoolResult(pool(POOL_B, 1), "TIMEOUT");
  assert.equal(failed.outcome, "error");
  assert.deepEqual(decideVerdict([a, failed], 2), { status: "limited_evidence", limitedReason: "upstream_failure" });
});
