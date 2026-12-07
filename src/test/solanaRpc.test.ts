import assert from "node:assert/strict";
import test from "node:test";
import { fetchMint } from "../connectors/solanaRpc.js";
import { UpstreamError } from "../errors.js";
import { MINT } from "./fixtures.js";

function rpcResponse(result: unknown, status = 200): typeof fetch {
  return (async () => new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result }), { status })) as typeof fetch;
}

test("fetchMint: mint SPL terbaca dengan slot dan decimals", async () => {
  let sentBody: unknown = null;
  const fetchImpl = (async (_input: string | URL | Request, init?: RequestInit) => {
    sentBody = JSON.parse(String(init?.body));
    return new Response(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        result: {
          context: { slot: 478551243 },
          value: {
            data: { program: "spl-token", parsed: { type: "mint", info: { decimals: 9 } }, space: 82 },
            owner: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
          },
        },
      }),
    );
  }) as typeof fetch;

  const result = await fetchMint(MINT, { url: "https://rpc.test", fetchImpl });
  assert.deepEqual(sentBody, {
    jsonrpc: "2.0",
    id: 1,
    method: "getAccountInfo",
    params: [MINT, { encoding: "jsonParsed", commitment: "finalized" }],
  });
  assert.equal(result.tokenProgram, "spl-token");
  assert.equal(result.decimals, 9);
  assert.equal(result.slot, 478551243);
  assert.equal(result.commitment, "finalized");
  assert.equal(result.explorerUrl, `https://explorer.solana.com/address/${MINT}`);
});

test("fetchMint: Token-2022 dikenali", async () => {
  const fetchImpl = rpcResponse({
    context: { slot: 1 },
    value: {
      data: { program: "spl-token", parsed: { type: "mint", info: { decimals: 6 } } },
      owner: "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb",
    },
  });
  const result = await fetchMint(MINT, { url: "https://rpc.test", fetchImpl });
  assert.equal(result.tokenProgram, "spl-token-2022");
});

test("fetchMint: account not found -> RPC_ACCOUNT_NOT_FOUND", async () => {
  const fetchImpl = rpcResponse({ context: { slot: 1 }, value: null });
  await assert.rejects(fetchMint(MINT, { url: "https://rpc.test", fetchImpl }), (err: unknown) => {
    return err instanceof UpstreamError && err.code === "RPC_ACCOUNT_NOT_FOUND";
  });
});

test("fetchMint: akun bukan mint -> RPC_NOT_A_MINT", async () => {
  const fetchImpl = rpcResponse({
    context: { slot: 1 },
    value: { data: { program: "spl-token", parsed: { type: "account", info: {} } }, owner: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA" },
  });
  await assert.rejects(fetchMint(MINT, { url: "https://rpc.test", fetchImpl }), (err: unknown) => {
    return err instanceof UpstreamError && err.code === "RPC_NOT_A_MINT";
  });
});

test("fetchMint: 429 dan jaringan putus dipetakan ke kode ringkas", async () => {
  const rl = (async () => new Response("{}", { status: 429 })) as typeof fetch;
  await assert.rejects(fetchMint(MINT, { url: "https://rpc.test", fetchImpl: rl }), (e: unknown) => e instanceof UpstreamError && e.code === "RPC_RATE_LIMITED");
  const down = (async () => {
    throw new Error("ECONNREFUSED");
  }) as typeof fetch;
  await assert.rejects(fetchMint(MINT, { url: "https://rpc.test", fetchImpl: down }), (e: unknown) => e instanceof UpstreamError && e.code === "RPC_UNREACHABLE");
});

test("fetchMint: AbortError menjadi TIMEOUT dan signal diteruskan ke fetch (temuan #2)", async () => {
  let seenSignal: AbortSignal | undefined;
  const hanging = (async (_input: string | URL | Request, init?: RequestInit) => {
    seenSignal = init?.signal ?? undefined;
    return new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
    });
  }) as typeof fetch;
  const controller = new AbortController();
  const pending = fetchMint(MINT, { url: "https://rpc.test", fetchImpl: hanging, signal: controller.signal });
  setTimeout(() => controller.abort(), 10);
  await assert.rejects(pending, (e: unknown) => e instanceof UpstreamError && e.code === "TIMEOUT");
  assert.equal(seenSignal, controller.signal, "signal harus sampai ke fetch");
});
