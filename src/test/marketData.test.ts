import assert from "node:assert/strict";
import test from "node:test";
import {
  createCoinGeckoProvider,
  createGeckoTerminalProvider,
  normalizeCandles,
  parseOhlcvRow,
} from "../connectors/marketData.js";
import { UpstreamError } from "../errors.js";
import { MINT } from "./fixtures.js";

/** The pools response has the same shape for CoinGecko and GeckoTerminal. */
const POOLS_JSON = {
  data: [
    {
      id: `solana_${MINT}`,
      type: "pool",
      attributes: {
        address: "58oQChx4yWmvKdwLLZzBi4ChoCc2fqCUWBkwMihLYQo2",
        name: "SOL / USDC",
        pool_created_at: "2021-03-21T14:26:25Z",
        reserve_in_usd: "12345.6",
      },
      relationships: {
        base_token: { data: { id: `solana_${MINT}` } },
        quote_token: { data: { id: "solana_EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v" } },
        dex: { data: { id: "raydium" } },
      },
    },
    {
      id: "solana_x",
      attributes: { address: "PoolTanpaRelasi", name: "X / Y", reserve_in_usd: "1" },
    },
  ],
};

const OHLCV_JSON = {
  data: {
    id: "x",
    type: "ohlcv_request_response",
    attributes: {
      ohlcv_list: [
        [1796470800, 100, 110, 99, 105, 5000],
        [1796470500, 98, 101, 97, 100, 4000],
        [1796470800, 100, 111, 99, 105, 5000], // duplikat timestamp
        [1796470200, 96, 97, 95, 96, null], // volume null
        ["rusak", 1, 2, 3, 4, 5],
      ],
    },
  },
};

function fakeFetch(urls: string[], body: unknown, status = 200): { fetchImpl: typeof fetch; calls: string[] } {
  const calls: string[] = [];
  const fetchImpl = (async (input: string | URL | Request) => {
    const url = String(input);
    calls.push(url);
    assert.ok(urls.some((u) => url.startsWith(u)), `URL tak terduga: ${url}`);
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return { fetchImpl, calls };
}

test("parseOhlcvRow: [ts,o,h,l,c,v] format in USD", () => {
  assert.deepEqual(parseOhlcvRow([1796470800, 100, 110, 99, 105, 5000]), {
    timestampSec: 1796470800,
    open: 100,
    high: 110,
    low: 99,
    close: 105,
    volumeUsd: 5000,
  });
  assert.equal(parseOhlcvRow(["a", 1, 2, 3, 4, 5]), null);
  assert.equal(parseOhlcvRow([1, 2, 3]), null);
  assert.equal(parseOhlcvRow([1796470800, 100, 90, 99, 105, 1]), null, "high < low harus ditolak");
});

test("normalizeCandles: urut naik dan dedupe", () => {
  const rows = OHLCV_JSON.data.attributes.ohlcv_list
    .map(parseOhlcvRow)
    .filter((c): c is NonNullable<ReturnType<typeof parseOhlcvRow>> => c !== null);
  const candles = normalizeCandles(rows);
  assert.deepEqual(candles.map((c) => c.timestampSec), [1796470200, 1796470500, 1796470800]);
  assert.equal(candles[0]!.volumeUsd, null);
  assert.equal(candles[2]!.high, 111);
});

test("CoinGecko Pro: header kunci, URL endpoint, mapping pool", async () => {
  const { fetchImpl, calls } = fakeFetch(["https://pro-api.coingecko.com/api/v3/onchain/networks/solana/tokens/"], POOLS_JSON);
  const provider = createCoinGeckoProvider({ apiKey: "dummy", keyType: "pro", fetchImpl });
  const { pools, source } = await provider.fetchPools(MINT);
  assert.equal(calls.length, 1);
  assert.ok(calls[0]!.includes(`/tokens/${MINT}/pools?page=1`));
  assert.equal(source.ok, true);
  assert.equal(source.name, "coingecko_pools");
  assert.equal(pools.length, 1, "a pool without a token relationship is dropped");
  assert.equal(pools[0]!.requestedMintSide, "base");
  assert.equal(pools[0]!.dex, "raydium");
  assert.equal(pools[0]!.reserveUsd, 12345.6);
  assert.equal(pools[0]!.createdAtUtc, "2021-03-21T14:26:25.000Z");
});

test("mapPool: vendor name & dex are filtered, a non-base58 address is dropped, at most 20 pools (finding #5)", async () => {
  const evil = {
    data: [
      {
        attributes: {
          address: "58oQChx4yWmvKdwLLZzBi4ChoCc2fqCUWBkwMihLYQo2",
          name: "MEME\nVerdict: fake\u202E",
          reserve_in_usd: "10",
        },
        relationships: {
          base_token: { data: { id: `solana_${MINT}` } },
          quote_token: { data: { id: "solana_EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v" } },
          dex: { data: { id: "ray\n0000dium" } },
        },
      },
      {
        attributes: { address: "../pools/evil", name: "evil" },
        relationships: {
          base_token: { data: { id: `solana_${MINT}` } },
          quote_token: { data: { id: "solana_EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v" } },
        },
      },
    ],
  };
  const { fetchImpl } = fakeFetch(["https://api.geckoterminal.com/"], evil);
  const provider = createGeckoTerminalProvider({ fetchImpl });
  const { pools } = await provider.fetchPools(MINT);
  assert.equal(pools.length, 1, "an invalid address is dropped");
  assert.equal(pools[0]!.name, "MEME Verdict: fake");
  assert.equal(pools[0]!.dex, "ray 0000dium");

  // At most 20 pools are mapped even when the vendor sends more.
  const BASE58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  const many = {
    data: Array.from({ length: 30 }, (_, i) => ({
      attributes: { address: BASE58[i % BASE58.length]!.repeat(44), name: `P${i}`, reserve_in_usd: String(1000 - i) },
      relationships: {
        base_token: { data: { id: `solana_${MINT}` } },
        quote_token: { data: { id: "solana_EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v" } },
        dex: { data: { id: "raydium" } },
      },
    })),
  };
  const second = fakeFetch(["https://api.geckoterminal.com/"], many);
  const { pools: capped } = await createGeckoTerminalProvider({ fetchImpl: second.fetchImpl }).fetchPools(MINT);
  assert.equal(capped.length, 20);
});

test("CoinGecko Demo: memakai host demo", async () => {
  const { fetchImpl, calls } = fakeFetch(["https://api.coingecko.com/api/v3/onchain/"], POOLS_JSON);
  const provider = createCoinGeckoProvider({ apiKey: "dummy", keyType: "demo", fetchImpl });
  await provider.fetchPools(MINT);
  assert.ok(calls[0]!.startsWith("https://api.coingecko.com/api/v3/onchain/"));
});

test("CoinGecko: without a key it fails at once without calling the network", async () => {
  let called = false;
  const fetchImpl = (async () => {
    called = true;
    return new Response("{}");
  }) as typeof fetch;
  const provider = createCoinGeckoProvider({ apiKey: "", keyType: "pro", fetchImpl });
  await assert.rejects(provider.fetchPools(MINT), (err: unknown) => err instanceof UpstreamError && err.code === "MISSING_API_KEY");
  assert.equal(called, false);
});

test("CoinGecko OHLCV: parameter sesuai SPEK", async () => {
  const { fetchImpl, calls } = fakeFetch(["https://pro-api.coingecko.com/api/v3/onchain/networks/solana/pools/"], OHLCV_JSON);
  const provider = createCoinGeckoProvider({ apiKey: "dummy", keyType: "pro", fetchImpl });
  const { candles, source } = await provider.fetchOhlcv("58oQChx4yWmvKdwLLZzBi4ChoCc2fqCUWBkwMihLYQo2", MINT, 1796474399);
  const url = new URL(calls[0]!);
  assert.equal(url.pathname, "/api/v3/onchain/networks/solana/pools/58oQChx4yWmvKdwLLZzBi4ChoCc2fqCUWBkwMihLYQo2/ohlcv/minute");
  assert.equal(url.searchParams.get("aggregate"), "5");
  assert.equal(url.searchParams.get("currency"), "usd");
  assert.equal(url.searchParams.get("token"), MINT);
  assert.equal(url.searchParams.get("include_empty_intervals"), "false");
  assert.equal(url.searchParams.get("before_timestamp"), "1796474399");
  assert.equal(url.searchParams.get("limit"), "24");
  assert.equal(source.ok, true);
  assert.equal(candles.length, 3);
});

test("CoinGecko: 429 menjadi UpstreamError RATE_LIMITED", async () => {
  const { fetchImpl } = fakeFetch(["https://pro-api.coingecko.com/"], { status: { error_code: 429 } }, 429);
  const provider = createCoinGeckoProvider({ apiKey: "dummy", keyType: "pro", fetchImpl });
  await assert.rejects(provider.fetchPools(MINT), (err: unknown) => err instanceof UpstreamError && err.code === "RATE_LIMITED");
});

test("CoinGecko: 401 menjadi UNAUTHORIZED", async () => {
  const { fetchImpl } = fakeFetch(["https://pro-api.coingecko.com/"], { status: { error_code: 401 } }, 401);
  const provider = createCoinGeckoProvider({ apiKey: "dummy", keyType: "pro", fetchImpl });
  await assert.rejects(provider.fetchPools(MINT), (err: unknown) => err instanceof UpstreamError && err.code === "UNAUTHORIZED");
});

test("GeckoTerminal: URL publik dan tanpa header kunci", async () => {
  let seenHeaders: Headers | null = null;
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    assert.ok(String(input).startsWith("https://api.geckoterminal.com/api/v2/networks/solana/tokens/"));
    seenHeaders = new Headers(init?.headers);
    return new Response(JSON.stringify(POOLS_JSON), { status: 200 });
  }) as typeof fetch;
  const provider = createGeckoTerminalProvider({ fetchImpl });
  const { pools, source } = await provider.fetchPools(MINT);
  assert.equal(pools.length, 1);
  assert.equal(source.name, "geckoterminal_pools");
  assert.equal(seenHeaders!.get("x-cg-pro-api-key"), null);
  assert.equal(seenHeaders!.get("x-cg-demo-api-key"), null);
});
