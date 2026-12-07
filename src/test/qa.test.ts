/**
 * Additional QA tests (7 Dec 2026) - Price Claim Replay.
 *
 * Covers scenarios the Developer tests did not:
 * exact time boundaries, extreme thresholds, a pool created exactly at the window start,
 * a quote-side mint, an empty upstream pool list, upstream 429/503 per stage,
 * gap candles / zero high / broken timestamps, and the total server rate limit.
 *
 * Every test uses stubs (no network), so it is safe to run at any time.
 * Written by QA; feature code was not changed.
 */
import assert from "node:assert/strict";
import test from "node:test";
import type { AddressInfo } from "node:net";
import { loadConfig } from "../config.js";
import { createApp, type AppDeps } from "../server/app.js";
import type { MarketDataProvider } from "../connectors/marketData.js";
import type { SolanaRpc } from "../connectors/solanaRpc.js";
import { fetchMint } from "../connectors/solanaRpc.js";
import { createGeckoTerminalProvider, parseOhlcvRow } from "../connectors/marketData.js";
import { UpstreamError } from "../errors.js";
import { decideVerdict, selectPools, summarizePool } from "../lib/evidence.js";
import { MAX_LOOKBACK_MS, validateClaimsQuery, WINDOW_MS } from "../lib/validate.js";
import { candle, END_MS, MINT, POOL_A, POOL_B, START_MS, pool } from "./fixtures.js";
import type { OhlcvCandle, SourceRecord } from "../types.js";

const S = START_MS / 1000;
const START_ISO = new Date(START_MS).toISOString().replace(".000Z", "Z");
/** "Now" for tests: one hour after the window ends. */
const NOW = END_MS + 60 * 60 * 1000;

function okSource(name: SourceRecord["name"]): SourceRecord {
  return { name, url: "https://example.test", status: 200, ok: true, fetchedAtUtc: new Date(NOW).toISOString(), errorCode: null };
}

function makeRpc(overrides: Partial<SolanaRpc> = {}): SolanaRpc {
  return {
    getMint: async (mint) => ({
      mint,
      ownerProgram: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
      tokenProgram: "spl-token",
      decimals: 9,
      slot: 478551243,
      commitment: "finalized",
      explorerUrl: `https://explorer.solana.com/address/${mint}`,
      observedAtUtc: new Date(NOW).toISOString(),
    }),
    ...overrides,
  };
}

function makeMarket(overrides: Partial<MarketDataProvider> = {}): MarketDataProvider {
  return {
    name: "coingecko",
    fetchPools: async () => ({ pools: [pool(POOL_A, 200), pool(POOL_B, 100)], source: okSource("coingecko_pools") }),
    fetchOhlcv: async () => ({
      candles: [candle(S, 200), candle(S + 300, 210), candle(S + 600, 150)],
      source: okSource("coingecko_ohlcv"),
    }),
    ...overrides,
  } as MarketDataProvider;
}

function makeDeps(overrides: Partial<AppDeps> = {}): AppDeps {
  return { config: loadConfig({}), market: makeMarket(), rpc: makeRpc(), now: () => NOW, ...overrides };
}

async function withServer(deps: AppDeps, fn: (base: string) => Promise<void>): Promise<void> {
  const { server } = createApp(deps);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  try {
    await fn(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

/* ---------- time boundaries (exactly at the rule edges) ---------- */

test("QA validate: a window that ends exactly now is accepted (start+60m == now)", () => {
  const q = validateClaimsQuery({ mint: MINT, start: START_ISO, thresholdUsd: "1" }, { now: START_MS + WINDOW_MS });
  assert.equal(q.endMs, START_MS + WINDOW_MS);
});

test("QA validate: tepat 30 hari diterima, lebih 1 ms ditolak", () => {
  const startMs = NOW - MAX_LOOKBACK_MS; // kelipatan 5 menit karena NOW dan MAX_LOOKBACK keduanya bulat menit
  const start = new Date(startMs).toISOString().replace(".000Z", "Z");
  const q = validateClaimsQuery({ mint: MINT, start, thresholdUsd: "1" }, { now: NOW });
  assert.equal(q.startMs, startMs);
  const older = new Date(startMs - 5 * 60 * 1000).toISOString().replace(".000Z", "Z");
  assert.throws(() => validateClaimsQuery({ mint: MINT, start: older, thresholdUsd: "1" }, { now: NOW }));
});

test("QA validate: ISO tanpa detik dan dengan milidetik diterima bila sejajar 5 menit", () => {
  const q1 = validateClaimsQuery({ mint: MINT, start: "2026-12-05T13:00Z", thresholdUsd: "1" }, { now: NOW });
  assert.equal(q1.startMs, START_MS);
  const q2 = validateClaimsQuery({ mint: MINT, start: "2026-12-05T13:00:00.000Z", thresholdUsd: "1" }, { now: NOW });
  assert.equal(q2.startMs, START_MS);
});

test("QA validate: tanggal mustahil (31 Feb) dan detik 60 ditolak", () => {
  for (const start of ["2026-02-31T13:00:00Z", "2026-12-05T13:00:60Z", "2026-13-01T13:00:00Z"]) {
    assert.throws(
      () => validateClaimsQuery({ mint: MINT, start, thresholdUsd: "1" }, { now: NOW }),
      (err: unknown) => (err as { code?: string }).code === "VALIDATION_ERROR",
      `harus menolak ${start}`,
    );
  }
});

test("QA validate: a 12-decimal threshold is accepted; plus sign, comma, Infinity, NaN, and inner spaces are rejected", () => {
  const q = validateClaimsQuery({ mint: MINT, start: START_ISO, thresholdUsd: "0.000000000001" }, { now: NOW });
  assert.equal(q.thresholdUsd, 1e-12);
  for (const t of ["+1", "1,5", "Infinity", "NaN", "1 000", "0x10", ".5", "1.", " 1 2 "]) {
    assert.throws(
      () => validateClaimsQuery({ mint: MINT, start: START_ISO, thresholdUsd: t }, { now: NOW }),
      `harus menolak ambang "${t}"`,
    );
  }
});

test("QA validate: a 31-character mint is rejected, 32 and 44 are accepted; surrounding whitespace is trimmed", () => {
  const m32 = "1".repeat(32);
  const m44 = "1".repeat(44);
  assert.equal(validateClaimsQuery({ mint: m32, start: START_ISO, thresholdUsd: "1" }, { now: NOW }).mint, m32);
  assert.equal(validateClaimsQuery({ mint: `  ${m44}  `, start: START_ISO, thresholdUsd: "1" }, { now: NOW }).mint, m44);
  assert.throws(() => validateClaimsQuery({ mint: "1".repeat(31), start: START_ISO, thresholdUsd: "1" }, { now: NOW }));
  assert.throws(() => validateClaimsQuery({ mint: "1".repeat(45), start: START_ISO, thresholdUsd: "1" }, { now: NOW }));
});

/* ---------- pool selection & evidence rules ---------- */

test("QA evidence: a pool created exactly at the window start counts; one created 1 ms later does not", () => {
  const exact = pool(POOL_A, 100, new Date(START_MS).toISOString());
  const after = pool(POOL_B, 900, new Date(START_MS + 1).toISOString());
  const selected = selectPools([exact, after], START_MS);
  assert.deepEqual(selected.map((p) => p.address), [POOL_A]);
});

test("QA evidence: reserve null diurutkan paling akhir, seri dipecah alamat", () => {
  const a = pool(POOL_A, null);
  const b = pool(POOL_B, 10);
  const c = pool("AVs9TA4nWDzfPJE9gGVNJMVhcQy3V9PGazuz33BfG2RA", 10);
  const selected = selectPools([a, b, c], START_MS);
  assert.deepEqual(selected.map((p) => p.address), [POOL_B, "AVs9TA4nWDzfPJE9gGVNJMVhcQy3V9PGazuz33BfG2RA", POOL_A]);
});

test("QA evidence: a gap in the middle of the window is still judged when >= 3 candles are valid", () => {
  // Slots 0,1,2 then jump to 9,10,11: 6 candles, 6 empty slots, no interpolation.
  const candles = [candle(S, 10), candle(S + 300, 11), candle(S + 600, 12), candle(S + 2700, 90), candle(S + 3000, 13), candle(S + 3300, 14)];
  const r = summarizePool(pool(POOL_A, 1), candles, START_MS, END_MS, 50);
  assert.equal(r.outcome, "ok");
  assert.equal(r.candleCount, 6);
  assert.equal(r.highestHighUsd, 90);
  assert.equal(r.thresholdReached, true);
  assert.equal(r.candles.length, 6, "empty slots are not filled with new candles");
});

test("QA evidence: high <= 0 dibuang walau volume ada; volume null tetap dihitung", () => {
  const zeroHigh: OhlcvCandle = { ...candle(S, 10), high: 0, low: 0 };
  const nullVolume = candle(S + 300, 20, null);
  const r = summarizePool(pool(POOL_A, 1), [zeroHigh, nullVolume, candle(S + 600, 21), candle(S + 900, 22)], START_MS, END_MS, 20);
  assert.equal(r.candleCount, 3, "candle high 0 tidak dihitung");
  assert.equal(r.outcome, "ok");
  assert.equal(r.highestHighUsd, 22);
});

test("QA evidence: two pools ok but only one sample selected stays limited (fewer_than_two_pools)", () => {
  const a = summarizePool(pool(POOL_A, 1), [candle(S, 30), candle(S + 300, 30), candle(S + 600, 30)], START_MS, END_MS, 25);
  assert.deepEqual(decideVerdict([a], 1), { status: "limited_evidence", limitedReason: "fewer_than_two_pools" });
});

/* ---------- broken candle parsing ---------- */

test("QA parseOhlcvRow: timestamp 0/negatif, high NaN, baris null, volume string non-numerik", () => {
  assert.equal(parseOhlcvRow([0, 1, 2, 0.5, 1, 5]), null, "timestamp 0 ditolak");
  assert.equal(parseOhlcvRow([-5, 1, 2, 0.5, 1, 5]), null, "timestamp negatif ditolak");
  assert.equal(parseOhlcvRow([S, 1, "abc", 0.5, 1, 5]), null, "high non-numerik ditolak");
  assert.equal(parseOhlcvRow(null), null);
  assert.equal(parseOhlcvRow({ ts: S }), null);
  const v = parseOhlcvRow([S, 1, 2, 0.5, 1, "banyak"]);
  assert.equal(v?.volumeUsd, null, "volume tak terbaca menjadi null, candle tetap dipakai");
  const strNums = parseOhlcvRow([String(S), "1", "2", "0.5", "1", "5"]);
  assert.equal(strNums?.high, 2, "angka string tetap diparse");
});

/* ---------- connectors: broken / failing upstream responses ---------- */

function jsonFetch(body: unknown, status = 200): typeof fetch {
  return (async () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })) as typeof fetch;
}

test("QA GeckoTerminal: pools data kosong -> daftar kosong (bukan error)", async () => {
  const provider = createGeckoTerminalProvider({ fetchImpl: jsonFetch({ data: [] }) });
  const { pools, source } = await provider.fetchPools(MINT);
  assert.equal(pools.length, 0);
  assert.equal(source.ok, true);
});

test("QA GeckoTerminal: 503 pools -> UPSTREAM_5XX; 429 ohlcv -> RATE_LIMITED; JSON rusak -> BAD_JSON", async () => {
  const p503 = createGeckoTerminalProvider({ fetchImpl: jsonFetch({ errors: [] }, 503) });
  await assert.rejects(p503.fetchPools(MINT), (e: unknown) => e instanceof UpstreamError && e.code === "UPSTREAM_5XX" && e.status === 503);
  const p429 = createGeckoTerminalProvider({ fetchImpl: jsonFetch({ errors: [] }, 429) });
  await assert.rejects(p429.fetchOhlcv(POOL_A, MINT, S + 3599), (e: unknown) => e instanceof UpstreamError && e.code === "RATE_LIMITED");
  const broken = (async () => new Response("<html>bukan json</html>", { status: 200 })) as typeof fetch;
  const pBad = createGeckoTerminalProvider({ fetchImpl: broken });
  await assert.rejects(pBad.fetchPools(MINT), (e: unknown) => e instanceof UpstreamError && e.code === "BAD_JSON");
});

test("QA GeckoTerminal: ohlcv_list hilang / null -> candle kosong tanpa error", async () => {
  const provider = createGeckoTerminalProvider({ fetchImpl: jsonFetch({ data: { attributes: {} } }) });
  const { candles } = await provider.fetchOhlcv(POOL_A, MINT, S + 3599);
  assert.deepEqual(candles, []);
  const provider2 = createGeckoTerminalProvider({ fetchImpl: jsonFetch({}) });
  assert.deepEqual((await provider2.fetchOhlcv(POOL_A, MINT, S + 3599)).candles, []);
});

test("QA RPC: error JSON-RPC, HTTP 500, dan JSON rusak dipetakan ke kode ringkas", async () => {
  const errPayload = (async () => new Response(JSON.stringify({ jsonrpc: "2.0", error: { code: -32000, message: "rahasia vendor" } }), { status: 200 })) as typeof fetch;
  await assert.rejects(fetchMint(MINT, { url: "https://rpc.test", fetchImpl: errPayload }), (e: unknown) => e instanceof UpstreamError && e.code === "RPC_ERROR");
  const http500 = (async () => new Response("gateway error", { status: 500 })) as typeof fetch;
  await assert.rejects(fetchMint(MINT, { url: "https://rpc.test", fetchImpl: http500 }), (e: unknown) => e instanceof UpstreamError && e.code === "RPC_HTTP_ERROR" && e.status === 500);
  const badJson = (async () => new Response("bukan json", { status: 200 })) as typeof fetch;
  await assert.rejects(fetchMint(MINT, { url: "https://rpc.test", fetchImpl: badJson }), (e: unknown) => e instanceof UpstreamError && e.code === "RPC_BAD_JSON");
});

/* ---------- end-to-end service with stubs (real HTTP, fake sources) ---------- */

test("QA server: 503 when the initial pool list fails, with no vendor leak", async () => {
  const deps = makeDeps({
    market: makeMarket({
      fetchPools: async () => {
        throw new UpstreamError("UPSTREAM_5XX", "vendor internal 10.1.2.3 failed", 503);
      },
    }),
  });
  await withServer(deps, async (base) => {
    const res = await fetch(`${base}/api/claims?mint=${MINT}&start=${START_ISO}&thresholdUsd=1`);
    assert.equal(res.status, 503);
    const text = await res.text();
    assert.equal(JSON.parse(text).error.code, "UPSTREAM_UNAVAILABLE");
    assert.ok(!text.includes("10.1.2.3"));
    assert.ok(!text.includes("vendor internal"));
  });
});

test("QA server: every pool fails OHLCV -> 200 limited_evidence upstream_failure, all pools error", async () => {
  const deps = makeDeps({
    market: makeMarket({
      fetchOhlcv: async () => {
        throw new UpstreamError("RATE_LIMITED", "429 vendor", 429);
      },
    }),
  });
  await withServer(deps, async (base) => {
    const res = await fetch(`${base}/api/claims?mint=${MINT}&start=${START_ISO}&thresholdUsd=1`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as Record<string, any>;
    assert.equal(body.status, "limited_evidence");
    assert.equal(body.limitedReason, "upstream_failure");
    assert.ok(body.pools.every((p: { outcome: string }) => p.outcome === "error"));
    assert.ok(body.sources.some((s: { ok: boolean; errorCode: string | null }) => !s.ok && s.errorCode === "RATE_LIMITED"));
  });
});

test("QA server: pool dibuat setelah jendela semua -> 200 limited fewer_than_two_pools + warning", async () => {
  const deps = makeDeps({
    market: makeMarket({
      fetchPools: async () => ({
        pools: [pool(POOL_A, 100, new Date(START_MS + 60_000).toISOString()), pool(POOL_B, 90, new Date(END_MS).toISOString())],
        source: okSource("coingecko_pools"),
      }),
    }),
  });
  await withServer(deps, async (base) => {
    const res = await fetch(`${base}/api/claims?mint=${MINT}&start=${START_ISO}&thresholdUsd=1`);
    const body = (await res.json()) as Record<string, any>;
    assert.equal(res.status, 200);
    assert.equal(body.status, "limited_evidence");
    assert.equal(body.limitedReason, "fewer_than_two_pools");
    assert.equal(body.pools.length, 0);
    assert.ok(body.warnings.some((w: { code: string }) => w.code === "NO_ELIGIBLE_POOLS"));
  });
});

test("QA server: mint sisi quote diproses; requestedMintSide quote tidak menggagalkan analisis", async () => {
  const quotePool = { ...pool(POOL_A, 100), baseToken: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", quoteToken: MINT, requestedMintSide: "quote" as const };
  const quotePool2 = { ...pool(POOL_B, 90), baseToken: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", quoteToken: MINT, requestedMintSide: "quote" as const };
  const deps = makeDeps({
    market: makeMarket({ fetchPools: async () => ({ pools: [quotePool, quotePool2], source: okSource("coingecko_pools") }) }),
  });
  await withServer(deps, async (base) => {
    const res = await fetch(`${base}/api/claims?mint=${MINT}&start=${START_ISO}&thresholdUsd=200`);
    const body = (await res.json()) as Record<string, any>;
    assert.equal(res.status, 200);
    assert.equal(body.status, "observed_multi_pool");
  });
});

test("QA server: batas total server (bukan per klien) -> 429 untuk klien berbeda", async () => {
  const config = loadConfig({ RATE_LIMIT_PER_CLIENT_PER_MIN: "100", RATE_LIMIT_SERVER_PER_MIN: "2" });
  const deps = makeDeps({ config, clientKey: () => "klien-tetap" });
  await withServer(deps, async (base) => {
    // Each request uses a different mint so it really calls the source
    // (the server quota is only taken for upstream calls, not for cache hits).
    assert.equal((await fetch(`${base}/api/claims?mint=${MINT}&start=${START_ISO}&thresholdUsd=1`)).status, 200);
    assert.equal((await fetch(`${base}/api/claims?mint=${POOL_A}&start=${START_ISO}&thresholdUsd=2`)).status, 200);
    const third = await fetch(`${base}/api/claims?mint=${POOL_B}&start=${START_ISO}&thresholdUsd=3`);
    assert.equal(third.status, 429, "klien baru tetap kena batas total server");
    assert.equal(((await third.json()) as any).error.code, "RATE_LIMITED");
    // Cached results are still served: the server quota protects the source, not the cache.
    assert.equal((await fetch(`${base}/api/claims?mint=${MINT}&start=${START_ISO}&thresholdUsd=1`)).status, 200);
  });
});

test("QA server: POST ke /api/claims dan /api/examples -> 405 dengan Allow GET", async () => {
  await withServer(makeDeps(), async (base) => {
    for (const path of ["/api/claims", "/api/examples?key=sol_reference"]) {
      const res = await fetch(base + path, { method: "POST" });
      assert.equal(res.status, 405);
      assert.equal(res.headers.get("allow"), "GET");
    }
  });
});

test("QA server: parameter ganda didahulukan yang pertama (perilaku URLSearchParams)", async () => {
  await withServer(makeDeps(), async (base) => {
    const res = await fetch(`${base}/api/claims?mint=${MINT}&mint=bad&start=${START_ISO}&thresholdUsd=200`);
    assert.equal(res.status, 200, "nilai pertama dipakai; catat sebagai perilaku, bukan bug");
  });
});

test("QA server: ambang sangat kecil (1e-12 ditulis desimal) dan sangat besar diterima", async () => {
  await withServer(makeDeps(), async (base) => {
    const tiny = await fetch(`${base}/api/claims?mint=${MINT}&start=${START_ISO}&thresholdUsd=0.000000000001`);
    assert.equal(tiny.status, 200);
    assert.equal(((await tiny.json()) as any).status, "observed_multi_pool");
    const huge = await fetch(`${base}/api/claims?mint=${MINT}&start=${START_ISO}&thresholdUsd=999999999999`);
    assert.equal(huge.status, 200);
    assert.equal(((await huge.json()) as any).status, "not_observed_in_sample");
  });
});
