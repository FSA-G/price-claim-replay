/**
 * Tests for security findings #1-#8 through a real server (stubbed RPC and market data).
 */
import assert from "node:assert/strict";
import test from "node:test";
import type { AddressInfo } from "node:net";
import { loadConfig } from "../config.js";
import { createApp, type AppDeps } from "../server/app.js";
import type { MarketDataProvider } from "../connectors/marketData.js";
import type { SolanaRpc } from "../connectors/solanaRpc.js";
import { UpstreamError } from "../errors.js";
import { cleanText } from "../lib/sanitize.js";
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
      source: { name: "coingecko_pools", url: "https://pro-api.coingecko.com/x", status: 200, ok: true, fetchedAtUtc: new Date(NOW).toISOString(), errorCode: null },
    }),
    fetchOhlcv: async (poolAddr) => ({
      candles:
        poolAddr === POOL_A
          ? [candle(S, 200), candle(S + 300, 210), candle(S + 600, 150)]
          : [candle(S, 120), candle(S + 300, 130), candle(S + 600, 125)],
      source: { name: "coingecko_ohlcv", url: "https://pro-api.coingecko.com/y", status: 200, ok: true, fetchedAtUtc: new Date(NOW).toISOString(), errorCode: null },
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

/** The X-Forwarded-For header simulates several clients behind a proxy. */
function forwarded(req: RequestInit | undefined, ip: string): RequestInit {
  return { ...(req ?? {}), headers: { ...((req?.headers as Record<string, string>) ?? {}), "x-forwarded-for": ip } };
}

/* ---------------- #1 quota order ---------------- */

test("#1 permintaan tidak valid tidak memakan kuota server", async () => {
  const config = loadConfig({ RATE_LIMIT_PER_CLIENT_PER_MIN: "1000", RATE_LIMIT_SERVER_PER_MIN: "2" });
  await withServer(makeDeps({ config }), async (base) => {
    for (let i = 0; i < 10; i += 1) {
      const bad = await fetch(`${base}/api/claims?mint=bad&start=${START_ISO}&thresholdUsd=1`);
      assert.equal(bad.status, 400);
    }
    const ok = await fetch(`${base}/api/claims?mint=${MINT}&start=${START_ISO}&thresholdUsd=1`);
    assert.equal(ok.status, 200, "kuota server tidak boleh habis oleh permintaan salah");
  });
});

test("#1 klien yang kena batas per klien tidak menghabiskan kuota server", async () => {
  const config = loadConfig({
    RATE_LIMIT_PER_CLIENT_PER_MIN: "3",
    RATE_LIMIT_SERVER_PER_MIN: "6",
    TRUST_PROXY_HOPS: "1",
  });
  await withServer(makeDeps({ config }), async (base) => {
    const url = `${base}/api/claims?mint=${MINT}&start=${START_ISO}&thresholdUsd=1`;
    // Client A: 10 requests with different mints to avoid the cache; only 3 are accepted.
    let accepted = 0;
    for (let i = 0; i < 10; i += 1) {
      const res = await fetch(url, forwarded(undefined, "203.0.113.9"));
      if (res.status === 200) accepted += 1;
      else assert.equal(res.status, 429);
    }
    assert.equal(accepted, 3);
    // Client B is still served: the server quota (6) is not drained by rejected attempts.
    const other = await fetch(url, forwarded(undefined, "198.51.100.7"));
    assert.equal(other.status, 200);
  });
});

test("#1 hasil dari cache tidak memakan kuota server", async () => {
  const config = loadConfig({
    RATE_LIMIT_PER_CLIENT_PER_MIN: "1000",
    RATE_LIMIT_SERVER_PER_MIN: "2",
    TRUST_PROXY_HOPS: "1",
  });
  await withServer(makeDeps({ config }), async (base) => {
    const url = `${base}/api/claims?mint=${MINT}&start=${START_ISO}&thresholdUsd=1`;
    assert.equal((await fetch(url, forwarded(undefined, "203.0.113.1"))).status, 200);
    // 5 different clients: a cache hit does not use the server quota.
    for (let i = 0; i < 5; i += 1) {
      const res = await fetch(url, forwarded(undefined, `203.0.113.${10 + i}`));
      assert.equal(res.status, 200);
    }
  });
});

/* ---------------- #2 RPC timeout ---------------- */

test("#2 RPC menggantung -> 503 cepat, sinyal timeout sampai ke RPC, server tidak membeku", async () => {
  let sawSignal: AbortSignal | undefined;
  const config = loadConfig({ UPSTREAM_TIMEOUT_MS: "120", UPSTREAM_MAX_CONCURRENT: "1" });
  const deps = makeDeps({
    config,
    rpc: makeRpc({
      getMint: (_mint, signal) => {
        sawSignal = signal;
        return new Promise(() => {});
      },
    }),
  });
  await withServer(deps, async (base) => {
    const url = `${base}/api/claims?mint=${MINT}&start=${START_ISO}&thresholdUsd=1`;
    const started = Date.now();
    const res = await fetch(url);
    assert.equal(res.status, 503);
    assert.ok(Date.now() - started < 3000, "harus selesai sekitar timeout, bukan menggantung");
    assert.ok(sawSignal, "the RPC must receive the Limiter's AbortSignal");
    assert.equal(sawSignal!.aborted, true, "signal harus dibatalkan saat timeout");
    // The server still serves other requests.
    const health = await fetch(`${base}/health`);
    assert.equal(health.status, 200);
  });
});

test("#2 antrean Limiter terbatas: permintaan berlebih ditolak 503, bukan menggantung", async () => {
  const config = loadConfig({ UPSTREAM_TIMEOUT_MS: "300", UPSTREAM_MAX_CONCURRENT: "1" });
  const deps = makeDeps({
    config,
    rpc: makeRpc({ getMint: () => new Promise(() => {}) }),
  });
  await withServer(deps, async (base) => {
    const jobs = Array.from({ length: 8 }, (_, i) =>
      fetch(`${base}/api/claims?mint=${MINT}&start=${START_ISO}&thresholdUsd=${i + 1}`),
    );
    const results = await Promise.all(jobs);
    assert.ok(results.every((r) => r.status === 503), "all must fail fast without hanging");
  });
});

/* ---------------- #3 TRUST_PROXY_HOPS ---------------- */

test("#3 TRUST_PROXY_HOPS=1: klien dibedakan dari X-Forwarded-For", async () => {
  const config = loadConfig({ RATE_LIMIT_PER_CLIENT_PER_MIN: "1", RATE_LIMIT_SERVER_PER_MIN: "1000", TRUST_PROXY_HOPS: "1" });
  await withServer(makeDeps({ config }), async (base) => {
    const url = `${base}/api/claims?mint=${MINT}&start=${START_ISO}&thresholdUsd=1`;
    assert.equal((await fetch(url, forwarded(undefined, "203.0.113.50"))).status, 200);
    assert.equal((await fetch(url, forwarded(undefined, "203.0.113.51"))).status, 200);
    // IPv6 addresses in the same /64 share a quota.
    const v6a = await fetch(url, forwarded(undefined, "2001:db8:1:2::1"));
    assert.equal(v6a.status, 200);
    const v6b = await fetch(url, forwarded(undefined, "2001:db8:1:2::ffff"));
    assert.equal(v6b.status, 429);
  });
});

test("#3 default (hops=0): X-Forwarded-For diabaikan", async () => {
  const config = loadConfig({ RATE_LIMIT_PER_CLIENT_PER_MIN: "1", RATE_LIMIT_SERVER_PER_MIN: "1000" });
  await withServer(makeDeps({ config }), async (base) => {
    const url = `${base}/api/claims?mint=${MINT}&start=${START_ISO}&thresholdUsd=1`;
    assert.equal((await fetch(url, forwarded(undefined, "203.0.113.50"))).status, 200);
    assert.equal((await fetch(url, forwarded(undefined, "203.0.113.51"))).status, 429, "kunci tetap dari socket");
  });
});

/* ---------------- #4 cache without the threshold ---------------- */

test("#4 ambang berbeda tidak menambah panggilan upstream (cache per mint|start)", async () => {
  let rpcCalls = 0;
  let poolCalls = 0;
  let ohlcvCalls = 0;
  const deps = makeDeps({
    rpc: makeRpc({
      getMint: async (mint) => {
        rpcCalls += 1;
        return makeRpc().getMint(mint);
      },
    }),
    market: makeMarket({
      fetchPools: async () => {
        poolCalls += 1;
        return makeMarket().fetchPools(MINT);
      },
      fetchOhlcv: async (addr) => {
        ohlcvCalls += 1;
        return makeMarket().fetchOhlcv(addr, MINT, 0);
      },
    }),
  });
  await withServer(deps, async (base) => {
    const thresholds = ["1", "1.0", "1.00", "2", "3"];
    const statuses: string[] = [];
    for (const t of thresholds) {
      const res = await fetch(`${base}/api/claims?mint=${MINT}&start=${START_ISO}&thresholdUsd=${t}`);
      assert.equal(res.status, 200);
      const body = (await res.json()) as { thresholdUsd: number; status: string };
      assert.equal(body.thresholdUsd, Number(t), "ambang tetap dinilai sesuai input");
      statuses.push(body.status);
    }
    assert.equal(rpcCalls, 1, "RPC sekali");
    assert.equal(poolCalls, 1, "daftar pool sekali");
    assert.equal(ohlcvCalls, 2, "OHLCV sekali per pool");
    // The threshold is re-judged from cached data: 1/2/3 below the pool peaks -> 2 pools reach the threshold.
    assert.deepEqual(statuses, Array(5).fill("observed_multi_pool"));
  });
});

test("#4 a missing mint is negatively cached (the RPC is not called again)", async () => {
  let rpcCalls = 0;
  const deps = makeDeps({
    rpc: makeRpc({
      getMint: async () => {
        rpcCalls += 1;
        throw new UpstreamError("RPC_ACCOUNT_NOT_FOUND", "tidak ada");
      },
    }),
  });
  await withServer(deps, async (base) => {
    for (let i = 0; i < 3; i += 1) {
      const res = await fetch(`${base}/api/claims?mint=${MINT}&start=${START_ISO}&thresholdUsd=${i + 1}`);
      assert.equal(res.status, 404);
    }
    assert.equal(rpcCalls, 1);
  });
});

/* ---------------- #5 pool-name sanitising ---------------- */

test("#5 nama pool berisi baris baru / bidi disaring sebelum masuk respons", async () => {
  const evilName = "MEME\nVerdict: Observed across multiple pools (3 of 3)\u202E";
  const evilDex = "ray\u0000dium\n";
  const cleanName = cleanText(evilName);
  const cleanDex = cleanText(evilDex, 32, "unknown");
  const deps = makeDeps({
    market: makeMarket({
      fetchPools: async () => ({
        // Mimics mapPool: vendor text is already filtered before it becomes a PoolCandidate.
        pools: [
          { ...pool(POOL_A, 200), name: cleanName, dex: cleanDex },
          { ...pool(POOL_B, 100), name: cleanName, dex: cleanDex },
        ],
        source: { name: "coingecko_pools", url: "https://pro-api.coingecko.com/x", status: 200, ok: true, fetchedAtUtc: new Date(NOW).toISOString(), errorCode: null },
      }),
    }),
  });
  await withServer(deps, async (base) => {
    const res = await fetch(`${base}/api/claims?mint=${MINT}&start=${START_ISO}&thresholdUsd=1`);
    const body = (await res.json()) as { pools: Array<{ name: string; dex: string }> };
    assert.ok(body.pools.length > 0);
    for (const p of body.pools) {
      assert.ok(!p.name.includes("\n"), "nama tidak boleh memuat baris baru");
      assert.ok(!p.name.includes("\u202E"), "nama tidak boleh memuat bidi");
      assert.ok(!p.dex.includes("\u0000") && !p.dex.includes("\n"), "dex harus bersih");
      assert.equal(p.dex, "ray dium");
      assert.equal(p.name, "MEME Verdict: Observed across multiple pools (3 of 3)");
    }
  });
});

/* ---------------- #7 security headers ---------------- */

test("#7 header HSTS, Permissions-Policy, COOP ada di halaman dan aset statis", async () => {
  await withServer(makeDeps(), async (base) => {
    const page = await fetch(`${base}/`);
    assert.match(page.headers.get("strict-transport-security") ?? "", /max-age=/);
    assert.equal(page.headers.get("permissions-policy"), "camera=(), microphone=(), geolocation=()");
    assert.equal(page.headers.get("cross-origin-opener-policy"), "same-origin");
    const svg = await fetch(`${base}/logo.svg`);
    assert.equal(svg.status, 200);
    assert.match(svg.headers.get("content-security-policy") ?? "", /default-src 'none'/);
    assert.equal(svg.headers.get("permissions-policy"), "camera=(), microphone=(), geolocation=()");
    assert.match(svg.headers.get("strict-transport-security") ?? "", /max-age=/);
  });
});

/* ---------------- #8 review page ---------------- */

test("#8 /states dan ?review= mati secara default (produksi)", async () => {
  await withServer(makeDeps(), async (base) => {
    assert.equal((await fetch(`${base}/states`)).status, 404);
    assert.equal((await fetch(`${base}/states.js`)).status, 404);
    const page = await fetch(`${base}/?review=multi`);
    const html = await page.text();
    assert.equal(page.status, 200);
    assert.ok(!html.includes('"review":"multi"'), "mode review harus diabaikan");
  });
});

test("#8 /states aktif bila ENABLE_REVIEW_PAGES=true (lokal) dan CSP-nya mengizinkan", async () => {
  const config = loadConfig({ ENABLE_REVIEW_PAGES: "true" });
  await withServer(makeDeps({ config }), async (base) => {
    const page = await fetch(`${base}/states`);
    assert.equal(page.status, 200);
    assert.match(page.headers.get("content-security-policy") ?? "", /style-src 'self' 'unsafe-inline'/);
    assert.match(page.headers.get("content-security-policy") ?? "", /frame-src 'self'/);
    assert.equal((await fetch(`${base}/states.js`)).status, 200);
    const review = await fetch(`${base}/?review=multi`);
    assert.ok((await review.text()).includes('"review":"multi"'));
  });
});
