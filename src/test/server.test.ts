import assert from "node:assert/strict";
import test from "node:test";
import type { AddressInfo } from "node:net";
import { loadConfig } from "../config.js";
import { createApp, type AppDeps } from "../server/app.js";
import type { MarketDataProvider } from "../connectors/marketData.js";
import type { SolanaRpc } from "../connectors/solanaRpc.js";
import { UpstreamError } from "../errors.js";
import { candle, END_MS, MINT, POOL_A, POOL_B, START_MS, pool } from "./fixtures.js";

const S = START_MS / 1000;
const START_ISO = new Date(START_MS).toISOString().replace(".000Z", "Z");
/** "Now" for tests: one hour after the window ends. */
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

test("GET /api/claims: dua pool mencapai ambang -> 200 observed_multi_pool", async () => {
  const deps = makeDeps({
    market: makeMarket({
      fetchOhlcv: async () => ({
        candles: [candle(S, 210), candle(S + 300, 215), candle(S + 600, 150)],
        source: { name: "coingecko_ohlcv", url: "u", status: 200, ok: true, fetchedAtUtc: new Date(NOW).toISOString(), errorCode: null },
      }),
    }),
  });
  await withServer(deps, async (base) => {
    const res = await fetch(`${base}/api/claims?mint=${MINT}&start=${START_ISO}&thresholdUsd=200`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as Record<string, any>;
    assert.equal(body.status, "observed_multi_pool");
    assert.equal(body.limitedReason, null);
    assert.equal(body.pools.length, 2);
    assert.equal(body.rpcSlot, 478551243);
    assert.equal(body.attribution.text, "Data by Coingecko API");
    assert.ok(body.method.length > 20);
    // The fixture only provides 2 pools: an informational warning as a stable code (QA-2).
    assert.deepEqual(body.warnings, [{ code: "FEWER_THAN_THREE_POOLS", count: 2 }]);
    assert.equal(res.headers.get("cache-control"), "no-store");
  });
});

test("GET /api/claims: satu pool mencapai ambang -> observed_single_pool", async () => {
  await withServer(makeDeps(), async (base) => {
    const res = await fetch(`${base}/api/claims?mint=${MINT}&start=${START_ISO}&thresholdUsd=200`);
    const body = (await res.json()) as Record<string, any>;
    assert.equal(res.status, 200);
    assert.equal(body.status, "observed_single_pool");
    const a = body.pools.find((p: { address: string }) => p.address === POOL_A);
    assert.equal(a.thresholdReached, true);
    assert.equal(a.highestHighUsd, 210);
  });
});

test("GET /api/claims: input salah -> 400 dengan details", async () => {
  await withServer(makeDeps(), async (base) => {
    const res = await fetch(`${base}/api/claims?mint=bad&start=${START_ISO}&thresholdUsd=0`);
    assert.equal(res.status, 400);
    const body = (await res.json()) as Record<string, any>;
    assert.equal(body.error.code, "VALIDATION_ERROR");
    assert.ok(body.error.details.mint);
    assert.ok(body.error.details.thresholdUsd);
  });
});

test("GET /api/claims: mint not found -> 404 MINT_NOT_FOUND", async () => {
  const deps = makeDeps({
    rpc: makeRpc({
      getMint: async () => {
        throw new UpstreamError("RPC_ACCOUNT_NOT_FOUND", "not found");
      },
    }),
  });
  await withServer(deps, async (base) => {
    const res = await fetch(`${base}/api/claims?mint=${MINT}&start=${START_ISO}&thresholdUsd=1`);
    assert.equal(res.status, 404);
    const body = (await res.json()) as Record<string, any>;
    assert.equal(body.error.code, "MINT_NOT_FOUND");
  });
});

test("GET /api/claims: RPC fails -> 503 without vendor details", async () => {
  const deps = makeDeps({
    rpc: makeRpc({
      getMint: async () => {
        throw new UpstreamError("RPC_UNREACHABLE", "internal: connect ECONNREFUSED 10.0.0.1:8899");
      },
    }),
  });
  await withServer(deps, async (base) => {
    const res = await fetch(`${base}/api/claims?mint=${MINT}&start=${START_ISO}&thresholdUsd=1`);
    assert.equal(res.status, 503);
    const text = await res.text();
    assert.ok(!text.includes("ECONNREFUSED"));
    assert.ok(!text.includes("10.0.0.1"));
    assert.equal(JSON.parse(text).error.code, "UPSTREAM_UNAVAILABLE");
  });
});

test("GET /api/claims: mint tanpa pool -> 200 limited_evidence", async () => {
  const deps = makeDeps({
    market: makeMarket({
      fetchPools: async () => ({
        pools: [],
        source: { name: "coingecko_pools", url: "u", status: 200, ok: true, fetchedAtUtc: new Date(NOW).toISOString(), errorCode: null },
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
  });
});

test("GET /api/claims: one pool fails to load -> 200 limited_evidence + pool error", async () => {
  const deps = makeDeps({
    market: makeMarket({
      fetchOhlcv: async (addr) => {
        if (addr === POOL_B) throw new UpstreamError("RATE_LIMITED", "vendor detail", 429);
        return {
          candles: [candle(S, 210), candle(S + 300, 215), candle(S + 600, 150)],
          source: { name: "coingecko_ohlcv", url: "u", status: 200, ok: true, fetchedAtUtc: new Date(NOW).toISOString(), errorCode: null },
        };
      },
    }),
  });
  await withServer(deps, async (base) => {
    const res = await fetch(`${base}/api/claims?mint=${MINT}&start=${START_ISO}&thresholdUsd=200`);
    const body = (await res.json()) as Record<string, any>;
    assert.equal(res.status, 200);
    assert.equal(body.status, "limited_evidence");
    assert.equal(body.limitedReason, "upstream_failure");
    const failed = body.pools.find((p: { address: string }) => p.address === POOL_B);
    assert.equal(failed.outcome, "error");
    assert.equal(failed.errorCode, "RATE_LIMITED");
    assert.ok(body.warnings.length > 0);
  });
});

test("GET /api/claims: hasil sukses di-cache (loader pool hanya sekali)", async () => {
  let poolCalls = 0;
  const deps = makeDeps({
    market: makeMarket({
      fetchPools: async () => {
        poolCalls += 1;
        return {
          pools: [pool(POOL_A, 200), pool(POOL_B, 100)],
          source: { name: "coingecko_pools", url: "u", status: 200, ok: true, fetchedAtUtc: new Date(NOW).toISOString(), errorCode: null },
        };
      },
    }),
  });
  await withServer(deps, async (base) => {
    const url = `${base}/api/claims?mint=${MINT}&start=${START_ISO}&thresholdUsd=200`;
    await fetch(url);
    await fetch(url);
    assert.equal(poolCalls, 1);
  });
});

test("GET /api/claims: batas per klien -> 429 + Retry-After", async () => {
  const config = loadConfig({ RATE_LIMIT_PER_CLIENT_PER_MIN: "2", RATE_LIMIT_SERVER_PER_MIN: "1000" });
  const deps = makeDeps({ config });
  await withServer(deps, async (base) => {
    const url = `${base}/api/claims?mint=${MINT}&start=${START_ISO}&thresholdUsd=1`;
    assert.equal((await fetch(url)).status, 200);
    assert.equal((await fetch(url)).status, 200);
    const third = await fetch(url);
    assert.equal(third.status, 429);
    assert.ok(Number(third.headers.get("retry-after")) > 0);
    assert.equal(((await third.json()) as any).error.code, "RATE_LIMITED");
  });
});

test("GET /health dan GET /", async () => {
  const deps = makeDeps({ config: loadConfig({ RATE_LIMIT_PER_CLIENT_PER_MIN: "100", RATE_LIMIT_SERVER_PER_MIN: "1000" }) });
  await withServer(deps, async (base) => {
    const health = await fetch(`${base}/health`);
    assert.equal(health.status, 200);
    assert.equal(((await health.json()) as any).ok, true);
    const page = await fetch(`${base}/`);
    assert.equal(page.status, 200);
    assert.match(page.headers.get("content-security-policy") ?? "", /default-src 'self'/);
    assert.match(await page.text(), /Data by/);
  });
});

test("rute tak dikenal -> 404 JSON", async () => {
  await withServer(makeDeps(), async (base) => {
    const res = await fetch(`${base}/api/lain`);
    assert.equal(res.status, 404);
    assert.equal(((await res.json()) as any).error.code, "VALIDATION_ERROR");
  });
});

test("GET / memuat struktur UI lengkap (10 keadaan) dan atribusi", async () => {
  await withServer(makeDeps(), async (base) => {
    const page = await fetch(`${base}/`);
    const html = await page.text();
    assert.match(html, /Curated examples/);
    assert.match(html, /Check a price claim/);
    assert.match(html, /Replay a price claim before you publish/);
    assert.match(html, /data-example="single_spike"/);
    assert.match(html, /https:\/\/www\.coingecko\.com\/en\/api/);
    assert.match(html, /open-graph\.png/);
    assert.match(html, /Check Solana price claims against historical data\./);
    assert.match(html, /src="\/logo\.svg"/);
    assert.match(html, /aria-live="polite"/);
    assert.equal((html.match(/<script type="application\/json"/g) ?? []).length, 1);
  });
});

test("aset statis tersaji dengan tipe benar, traversal ditolak", async () => {
  await withServer(makeDeps(), async (base) => {
    const css = await fetch(`${base}/styles.css`);
    assert.equal(css.status, 200);
    assert.match(css.headers.get("content-type") ?? "", /text\/css/);
    const js = await fetch(`${base}/app.js`);
    assert.equal(js.status, 200);
    assert.match(js.headers.get("content-type") ?? "", /javascript/);
    const logo = await fetch(`${base}/logo.svg`);
    assert.equal(logo.status, 200);
    const traversal = await fetch(`${base}/..%2f..%2fpackage.json`);
    assert.equal(traversal.status, 404);
    const unknown = await fetch(`${base}/tidak-ada.js`);
    assert.equal(unknown.status, 404);
  });
});

test("GET /api/examples: a known example returns a result, an unknown one returns 400", async () => {
  const deps = makeDeps({ now: () => Date.parse("2026-12-07T23:00:00Z") });
  await withServer(deps, async (base) => {
    const ok = await fetch(`${base}/api/examples?key=sol_reference`);
    assert.equal(ok.status, 200);
    const body = (await ok.json()) as any;
    assert.equal(body.key, "sol_reference");
    assert.equal(body.error, null);
    assert.equal(body.result.status, "observed_multi_pool");
    const bad = await fetch(`${base}/api/examples?key=tidak-ada`);
    assert.equal(bad.status, 400);
  });
});

test("GET /api/examples: kegagalan upstream dilaporkan dalam body 200", async () => {
  const deps = makeDeps({
    now: () => Date.parse("2026-12-07T23:00:00Z"),
    rpc: makeRpc({
      getMint: async () => {
        throw new UpstreamError("RPC_ACCOUNT_NOT_FOUND", "not found");
      },
    }),
  });
  await withServer(deps, async (base) => {
    const res = await fetch(`${base}/api/examples?key=single_spike`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as any;
    assert.equal(body.result, null);
    assert.equal(body.error.status, 404);
    assert.equal(body.error.code, "MINT_NOT_FOUND");
  });
});

