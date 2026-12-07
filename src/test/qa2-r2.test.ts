/**
 * Security finding R2 test (second re-check): local-load BUSY/TIMEOUT must not
 * be negatively cached for 30 seconds, including when the failure happens in mint
 * verification or in the pool-list fetch.
 */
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

/** Security probe4 pattern: the source fails briefly then recovers, the same key is requested 3 times. */
test("R2 mint verification: TIMEOUT then BUSY then a healthy source -> 503, 503, 200", async () => {
  const codes = ["TIMEOUT", "BUSY"];
  let rpcCalls = 0;
  const config = loadConfig({ RATE_LIMIT_PER_CLIENT_PER_MIN: "1000", RATE_LIMIT_SERVER_PER_MIN: "1000" });
  const deps = makeDeps({
    config,
    rpc: makeRpc({
      getMint: async (mint) => {
        rpcCalls += 1;
        const code = codes[rpcCalls - 1];
        if (code) throw new UpstreamError(code, "beban lokal");
        return makeRpc().getMint(mint);
      },
    }),
  });
  await withServer(deps, async (base) => {
    const url = `${base}/api/claims?mint=${MINT}&start=${START_ISO}&thresholdUsd=1`;
    const statuses: number[] = [];
    for (let i = 0; i < 3; i += 1) statuses.push((await fetch(url)).status);
    assert.deepEqual(statuses, [503, 503, 200], "beban lokal tidak boleh di-cache negatif");
    assert.equal(rpcCalls, 3);
  });
});

test("R2 pool list: BUSY then a healthy source -> 503, 200 for the same key", async () => {
  let poolCalls = 0;
  const config = loadConfig({ RATE_LIMIT_PER_CLIENT_PER_MIN: "1000", RATE_LIMIT_SERVER_PER_MIN: "1000" });
  const deps = makeDeps({
    config,
    market: makeMarket({
      fetchPools: async () => {
        poolCalls += 1;
        if (poolCalls === 1) throw new UpstreamError("BUSY", "beban lokal");
        return makeMarket().fetchPools(MINT);
      },
    }),
  });
  await withServer(deps, async (base) => {
    const url = `${base}/api/claims?mint=${MINT}&start=${START_ISO}&thresholdUsd=1`;
    assert.equal((await fetch(url)).status, 503);
    assert.equal((await fetch(url)).status, 200, "BUSY lokal tidak boleh di-cache negatif");
    assert.equal(poolCalls, 2);
  });
});

test("R2 a real source outage (RPC_UNREACHABLE) is still negatively cached for the same key", async () => {
  let rpcCalls = 0;
  const config = loadConfig({ RATE_LIMIT_PER_CLIENT_PER_MIN: "1000", RATE_LIMIT_SERVER_PER_MIN: "1000" });
  const deps = makeDeps({
    config,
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
