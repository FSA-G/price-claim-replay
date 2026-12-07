/**
 * Tests for the fixes of Finding 5 part 2 (QA + Security re-check R1/R2).
 *
 * - QA-1: /states shows the /?review=... iframe (CSP frame-ancestors 'self',
 *   XFO SAMEORIGIN) only when ENABLE_REVIEW_PAGES=true; production stays DENY.
 * - QA-2: warnings[] are stable codes and every server error message is in English.
 * - QA-note: the example label is neutral, not a fixed verdict.
 * - SEC-R1: short-form IPv6 is expanded before grouping per /64.
 * - SEC-R2: BUSY/TIMEOUT caused by local load is not negatively cached.
 */
import assert from "node:assert/strict";
import test from "node:test";
import type { AddressInfo } from "node:net";
import { loadConfig } from "../config.js";
import { createApp, expandIPv6, type AppDeps } from "../server/app.js";
import type { MarketDataProvider } from "../connectors/marketData.js";
import type { SolanaRpc } from "../connectors/solanaRpc.js";
import { AppError, ERROR_MESSAGES, UpstreamError } from "../errors.js";
import { isWarningCode } from "../lib/warnings.js";
import { candle, END_MS, MINT, POOL_A, POOL_B, START_MS, pool } from "./fixtures.js";

const S = START_MS / 1000;
const START_ISO = new Date(START_MS).toISOString().replace(".000Z", "Z");
const NOW = END_MS + 60 * 60 * 1000;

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
    fetchPools: async () => ({
      pools: [pool(POOL_A, 200), pool(POOL_B, 100)],
      source: { name: "coingecko_pools", url: "u", status: 200, ok: true, fetchedAtUtc: new Date(NOW).toISOString(), errorCode: null },
    }),
    fetchOhlcv: async () => ({
      candles: [candle(S, 210), candle(S + 300, 215), candle(S + 600, 150)],
      source: { name: "coingecko_ohlcv", url: "u", status: 200, ok: true, fetchedAtUtc: new Date(NOW).toISOString(), errorCode: null },
    }),
    ...overrides,
  } as MarketDataProvider;
}

function makeDeps(overrides: Partial<AppDeps> = {}): AppDeps {
  return {
    config: loadConfig({}),
    market: makeMarket(),
    rpc: makeRpc(),
    now: () => NOW,
    ...overrides,
  };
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

function forwarded(ip: string): RequestInit {
  return { headers: { "x-forwarded-for": ip } };
}

/* ---------------- QA-1: /states page ---------------- */

test("QA-1 review aktif: /?review= boleh di-frame dari origin sendiri, /states memakai style inline", async () => {
  const config = loadConfig({ ENABLE_REVIEW_PAGES: "true" });
  await withServer(makeDeps({ config }), async (base) => {
    const states = await fetch(`${base}/states`);
    assert.equal(states.status, 200);
    const statesCsp = states.headers.get("content-security-policy") ?? "";
    assert.match(statesCsp, /style-src 'self' 'unsafe-inline'/, "style inline halaman /states harus diizinkan");
    assert.match(statesCsp, /frame-src 'self'/);
    assert.match(statesCsp, /frame-ancestors 'self'/);
    assert.equal(states.headers.get("x-frame-options"), "SAMEORIGIN");
    assert.ok((await states.text()).includes('src="/?review=empty"'));

    // The iframe loads /?review=<state>: its CSP must allow the same-origin parent.
    const review = await fetch(`${base}/?review=multi`);
    assert.equal(review.status, 200);
    const csp = review.headers.get("content-security-policy") ?? "";
    assert.match(csp, /frame-ancestors 'self'/);
    assert.ok(!/frame-ancestors 'none'/.test(csp));
    assert.equal(review.headers.get("x-frame-options"), "SAMEORIGIN");
    assert.match(csp, /script-src 'self'/);
    assert.match(csp, /default-src 'self'/);
  });
});

test("QA-1 produksi (review mati): halaman utama tetap DENY dan ?review= diabaikan", async () => {
  await withServer(makeDeps(), async (base) => {
    for (const path of ["/", "/?review=multi"]) {
      const res = await fetch(`${base}${path}`);
      assert.equal(res.status, 200);
      assert.match(res.headers.get("content-security-policy") ?? "", /frame-ancestors 'none'/, path);
      assert.equal(res.headers.get("x-frame-options"), "DENY", path);
      assert.ok(!(await res.text()).includes('"review":"multi"'), `${path} tidak boleh masuk mode review`);
    }
  });
});

/* ---------------- QA-2: warnings & English error messages ---------------- */

test("QA-2 warnings[] hanya berisi kode stabil yang dikenal klien", async () => {
  await withServer(makeDeps(), async (base) => {
    const res = await fetch(`${base}/api/claims?mint=${MINT}&start=${START_ISO}&thresholdUsd=1`);
    const body = (await res.json()) as { warnings: Array<{ code: string; count?: number }> };
    assert.ok(body.warnings.length > 0);
    for (const w of body.warnings) {
      assert.equal(typeof w, "object");
      assert.ok(isWarningCode(w.code), `kode peringatan tak dikenal: ${w.code}`);
      assert.ok(!/\s/.test(w.code), "kode tidak boleh memuat spasi/kalimat");
    }
    assert.deepEqual(body.warnings, [{ code: "FEWER_THAN_THREE_POOLS", count: 2 }]);
  });
});

test("QA-2 pesan error API berbahasa Inggris dan tanpa kalimat vendor", async () => {
  const cases: Array<{ deps: AppDeps; path: string; status: number; code: string }> = [
    { deps: makeDeps(), path: `/api/claims?mint=bad&start=${START_ISO}&thresholdUsd=0`, status: 400, code: "VALIDATION_ERROR" },
    {
      deps: makeDeps({ rpc: makeRpc({ getMint: async () => { throw new UpstreamError("RPC_ACCOUNT_NOT_FOUND", "tidak ada"); } }) }),
      path: `/api/claims?mint=${MINT}&start=${START_ISO}&thresholdUsd=1`,
      status: 404,
      code: "MINT_NOT_FOUND",
    },
    {
      deps: makeDeps({ rpc: makeRpc({ getMint: async () => { throw new UpstreamError("RPC_UNREACHABLE", "connect ECONNREFUSED 10.0.0.1:8899"); } }) }),
      path: `/api/claims?mint=${MINT}&start=${START_ISO}&thresholdUsd=1`,
      status: 503,
      code: "UPSTREAM_UNAVAILABLE",
    },
    { deps: makeDeps(), path: `/api/examples?key=nope`, status: 400, code: "VALIDATION_ERROR" },
    { deps: makeDeps(), path: `/nope`, status: 404, code: "VALIDATION_ERROR" },
  ];
  for (const c of cases) {
    await withServer(c.deps, async (base) => {
      const res = await fetch(`${base}${c.path}`);
      assert.equal(res.status, c.status, c.path);
      const text = await res.text();
      const body = JSON.parse(text) as { error: { code: string; message: string; details?: Record<string, string> } };
      assert.equal(body.error.code, c.code);
      assert.match(body.error.message, /^[A-Z][\x20-\x7E]*$/, `pesan harus ASCII Inggris: ${body.error.message}`);
      assert.ok(!/ECONNREFUSED|10\.0\.0\.1/.test(text), "detail vendor tidak boleh bocor");
      for (const detail of Object.values(body.error.details ?? {})) {
        assert.match(detail, /^[A-Z][\x20-\x7E]*$/, `detail harus ASCII Inggris: ${detail}`);
      }
    });
  }
  assert.equal(ERROR_MESSAGES.validation, "Invalid request parameters.");
});

test("QA-2 AppError statis memakai pesan Inggris", () => {
  assert.equal(AppError.mintNotFound().message, ERROR_MESSAGES.mintNotFound);
  assert.equal(AppError.rateLimited(3).message, ERROR_MESSAGES.rateLimited);
  assert.equal(AppError.upstreamUnavailable().message, ERROR_MESSAGES.poolSamplingFailed);
  assert.equal(AppError.validation({ mint: "x" }).message, ERROR_MESSAGES.validation);
});

/* ---------------- QA-note: example label ---------------- */

test("QA-note: the example label is neutral, not a fixed verdict", async () => {
  await withServer(makeDeps(), async (base) => {
    const html = await (await fetch(`${base}/`)).text();
    assert.ok(html.includes("Live replay") && html.includes("verdict may differ"), "the example label must use the neutral tag");
    assert.ok(html.includes('class="tag tag-neutral"'));
    assert.ok(!html.includes("Observed in one pool</span></span>"), "a fixed verdict label must not appear on the example card");
  });
});

/* ---------------- SEC-R1: short-form IPv6 ---------------- */

test("SEC-R1 expandIPv6: bentuk penuh, pendek, dan tidak valid", () => {
  assert.deepEqual(expandIPv6("2a01:04f8:0000:0000:0000:0000:0000:0001"), [
    "2a01", "04f8", "0000", "0000", "0000", "0000", "0000", "0001",
  ]);
  assert.deepEqual(expandIPv6("2a01:4f8::1:1"), ["2a01", "04f8", "0000", "0000", "0000", "0000", "0001", "0001"]);
  assert.deepEqual(expandIPv6("::1"), ["0000", "0000", "0000", "0000", "0000", "0000", "0000", "0001"]);
  assert.equal(expandIPv6("2a01:4f8:1:2:3:4:5:6:7"), null);
  assert.equal(expandIPv6("2a01:4f8:1:2:3:4:5"), null);
  assert.equal(expandIPv6("203.0.113.5"), null);
  assert.equal(expandIPv6("2a01:4f8:zzzz::1"), null);
});

test("SEC-R1 IPv6 bentuk pendek dalam satu /64 berbagi batas per klien", async () => {
  const config = loadConfig({ RATE_LIMIT_PER_CLIENT_PER_MIN: "5", RATE_LIMIT_SERVER_PER_MIN: "1000", TRUST_PROXY_HOPS: "1" });
  await withServer(makeDeps({ config }), async (base) => {
    const url = `${base}/api/claims?mint=${MINT}&start=${START_ISO}&thresholdUsd=1`;
    const statuses: number[] = [];
    for (let i = 1; i <= 7; i += 1) {
      // All addresses sit in the same /64, written in short form.
      const res = await fetch(url, forwarded(`2a01:4f8::${i}:1`));
      statuses.push(res.status);
    }
    assert.deepEqual(statuses, [200, 200, 200, 200, 200, 429, 429]);
  });
});

test("SEC-R1 /64 berbeda tetap punya kuota sendiri; IPv4-mapped dipakai sebagai IPv4", async () => {
  const config = loadConfig({ RATE_LIMIT_PER_CLIENT_PER_MIN: "1", RATE_LIMIT_SERVER_PER_MIN: "1000", TRUST_PROXY_HOPS: "1" });
  await withServer(makeDeps({ config }), async (base) => {
    const url = `${base}/api/claims?mint=${MINT}&start=${START_ISO}&thresholdUsd=1`;
    assert.equal((await fetch(url, forwarded("2a01:4f8::1:1"))).status, 200);
    assert.equal((await fetch(url, forwarded("2a01:4f8:0:1::1"))).status, 200, "/64 lain tetap boleh");
    assert.equal((await fetch(url, forwarded("::ffff:203.0.113.9"))).status, 200);
    assert.equal((await fetch(url, forwarded("::ffff:203.0.113.9"))).status, 429, "IPv4 yang sama berbagi kuota");
  });
});

/* ---------------- SEC-R2: local-load negative cache ---------------- */

test("SEC-R2 BUSY/TIMEOUT lokal tidak di-cache: kunci yang sama dilayani lagi setelah beban reda", async () => {
  // Max=1 and queue 4 (default max * 4): one slow request holds the slot,
  // 4 other requests fill the queue, and the 6th request is rejected with BUSY by the server itself.
  const config = loadConfig({ UPSTREAM_TIMEOUT_MS: "5000", UPSTREAM_MAX_CONCURRENT: "1" });
  let rpcCalls = 0;
  let release: (() => void) | null = null;
  const hanging = (): Promise<never> =>
    new Promise<never>((_resolve, reject) => {
      release = (): void => reject(new UpstreamError("RPC_UNREACHABLE", "connect ECONNREFUSED"));
    });
  const deps = makeDeps({
    config,
    rpc: makeRpc({
      getMint: async (mint) => {
        rpcCalls += 1;
        if (rpcCalls === 1) return hanging();
        return makeRpc().getMint(mint);
      },
    }),
  });
  const { server, service } = createApp(deps); // service dipakai untuk memeriksa cache negatif
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const base = `http://127.0.0.1:${port}`;
  try {
    // The same key (mint|start) so both go through the same path.
    const url = `${base}/api/claims?mint=${MINT}&start=${START_ISO}&thresholdUsd=1`;
    const slow = fetch(url);
    // Wait until the first RPC call really holds the slot.
    for (let i = 0; i < 100 && rpcCalls === 0; i += 1) await new Promise((r) => setTimeout(r, 10));
    assert.equal(rpcCalls, 1);
    // Fill the queue (max = max * 4 = 4) with different requests.
    const fillers = Array.from({ length: 4 }, (_, i) =>
      fetch(`${base}/api/claims?mint=${MINT}&start=${new Date(START_MS + (i + 1) * 300_000).toISOString().replace(".000Z", "Z")}&thresholdUsd=1`),
    );
    await new Promise((r) => setTimeout(r, 200));
    const busy = await fetch(`${base}/api/claims?mint=${POOL_B}&start=${START_ISO}&thresholdUsd=9`);
    assert.equal(busy.status, 503, "antrean penuh harus ditolak 503");
    const busyBody = (await busy.json()) as any;
    assert.equal(busyBody.error.code, "UPSTREAM_UNAVAILABLE");
    const releaser = release as unknown as (() => void) | null;
    releaser?.();
    await Promise.all(fillers.map((p) => p.catch(() => undefined)));
    await slow.catch(() => undefined);
    // Local load has passed: the request that failed with BUSY must not be cached.
    assert.equal(service.isCached({ mint: POOL_B, start: START_ISO }), false);
    // Local load has passed: the same key (the mint|start that failed with BUSY) must
    // be served again from the source, not with a 503 from a 30-second negative cache.
    assert.equal(service.isCached({ mint: POOL_B, start: START_ISO }), false);
    const again = await fetch(`${base}/api/claims?mint=${POOL_B}&start=${START_ISO}&thresholdUsd=9`);
    assert.equal(again.status, 200, "503 BUSY lokal tidak boleh di-cache 30 detik untuk kunci yang sama");
    await again.arrayBuffer();
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("SEC-R2 a real source outage (not local load) is still briefly negatively cached", async () => {
  let rpcCalls = 0;
  const deps = makeDeps({
    rpc: makeRpc({
      getMint: async () => {
        rpcCalls += 1;
        throw new UpstreamError("RPC_UNREACHABLE", "connect ECONNREFUSED");
      },
    }),
  });
  await withServer(deps, async (base) => {
    const url = `${base}/api/claims?mint=${MINT}&start=${START_ISO}&thresholdUsd=1`;
    for (let i = 0; i < 3; i += 1) assert.equal((await fetch(url)).status, 503);
    assert.equal(rpcCalls, 1, "a real source outage is still briefly cached");
  });
});
