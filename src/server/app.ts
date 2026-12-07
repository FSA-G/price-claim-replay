/**
 * Single-origin HTTP server: web page, static assets, and JSON endpoints.
 * Never forwards raw URLs, secret headers, or vendor error messages to clients.
 */
import http from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { AppError, ERROR_MESSAGES } from "../errors.js";
import type { AppConfig } from "../config.js";
import { FixedWindowRateLimiter, Limiter } from "../lib/limits.js";
import { TtlCache } from "../lib/cache.js";
import { ClaimService, type RawWindow } from "../services/claims.js";
import { validateClaimsQuery } from "../lib/validate.js";
import { createCoinGeckoProvider, createGeckoTerminalProvider, type MarketDataProvider } from "../connectors/marketData.js";
import { fetchMint, type SolanaRpc } from "../connectors/solanaRpc.js";
import type { ApiErrorBody, ClaimsResponse } from "../types.js";
import { renderHomePage } from "../web/page.js";
import { renderStatesPage, reviewScript, isReviewState } from "../web/states.js";
import { EXAMPLES, type ExampleCase } from "../web/examples.js";
import { SECURITY_HEADERS, homeCsp, serveStatic, type StaticRoot } from "./static.js";
import { PUBLIC_DIR } from "./paths.js";

export interface AppDeps {
  config: AppConfig;
  market: MarketDataProvider;
  rpc: SolanaRpc;
  now?: () => number;
  clientKey?: (req: IncomingMessage) => string;
  /** Static-asset folder; defaults to app/public. */
  staticRoot?: StaticRoot;
  /** Example cases; defaults to the list in web/examples.ts. */
  examples?: ExampleCase[];
}

export interface AppInstance {
  server: http.Server;
  service: ClaimService;
}

function sendJson(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(payload),
    "cache-control": "no-store",
    ...SECURITY_HEADERS,
    ...headers,
  });
  res.end(payload);
}

function sendError(res: ServerResponse, err: AppError): void {
  const body: ApiErrorBody = { error: { code: err.code, message: err.message } };
  if (err.details) body.error.details = err.details;
  const headers: Record<string, string> = {};
  if (err.retryAfterSec !== undefined) {
    body.error.retryAfterSec = err.retryAfterSec;
    headers["retry-after"] = String(err.retryAfterSec);
  }
  sendJson(res, err.status, body, headers);
}

function sendHtml(
  res: ServerResponse,
  status: number,
  html: string,
  extraHeaders: Record<string, string> = {},
  overrides: Record<string, string> = {},
): void {
  const headers = { ...SECURITY_HEADERS, ...extraHeaders, ...overrides };
  res.writeHead(status, {
    "content-type": "text/html; charset=utf-8",
    "content-length": Buffer.byteLength(html),
    "cache-control": "no-cache",
    ...headers,
  });
  res.end(html);
}

/**
 * Client key for rate limiting (finding #3).
 *
 * IPv6 addresses are grouped per /64 because one device or network usually holds
 * the whole /64. Security finding R1: a short-form address (`2a01:4f8::1`) must
 * be expanded to eight full groups first; otherwise the device part leaks into
 * the key and an attacker can use many addresses inside the same /64.
 */
export function expandIPv6(ip: string): string[] | null {
  // Drop the zone id (fe80::1%eth0) and lowercase everything.
  const bare = ip.split("%")[0]!.toLowerCase();
  if (!bare.includes(":")) return null;
  const halves = bare.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const hasGap = halves.length === 2;
  const missing = 8 - head.length - tail.length;
  if (hasGap ? missing < 1 : missing !== 0) return null;
  const groups = [...head, ...Array(hasGap ? missing : 0).fill("0"), ...tail];
  if (groups.length !== 8) return null;
  if (groups.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return null;
  return groups.map((g) => g.padStart(4, "0"));
}

function ipv6Prefix64(ip: string): string | null {
  const groups = expandIPv6(ip);
  if (!groups) return null;
  return groups.slice(0, 4).join(":") + "::/64";
}

function defaultClientKey(config: AppConfig): (req: IncomingMessage) => string {
  return (req) => {
    let ip = req.socket.remoteAddress ?? "unknown";
    const hops = config.trustProxyHops;
    if (hops > 0) {
      // Read from the RIGHT: the rightmost hop is the closest and most trusted proxy.
      const chain = String(req.headers["x-forwarded-for"] ?? "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      ip = chain[chain.length - hops] ?? ip;
    }
    // An IPv4-mapped IPv6 address ([::ffff:203.0.113.5]) is treated as plain IPv4.
    const bracketed = ip.startsWith("[") ? ip.slice(1, ip.indexOf("]")) : ip;
    const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(bracketed);
    if (mapped) return mapped[1]!;
    const prefix = ipv6Prefix64(bracketed);
    if (prefix) return prefix;
    return bracketed;
  };
}

/** Build the app instance without listening yet (easy to test). */
export function createApp(deps: AppDeps): AppInstance {
  const { config } = deps;
  const limiter = new Limiter(config.upstreamMaxConcurrent, config.upstreamTimeoutMs);
  const cache = new TtlCache<RawWindow>(config.claimsCacheTtlMs, deps.now);
  const service = new ClaimService({ config, market: deps.market, rpc: deps.rpc, cache, limiter, now: deps.now });
  const clientLimiter = new FixedWindowRateLimiter(config.rateLimitPerClientPerMin);
  const serverLimiter = new FixedWindowRateLimiter(config.rateLimitServerPerMin);
  const clientKey = deps.clientKey ?? defaultClientKey(config);
  const staticRoot = deps.staticRoot ?? { dir: PUBLIC_DIR };
  const examples = deps.examples ?? EXAMPLES;

  const server = http.createServer((req, res) => {
    void handle(req, res).catch((err: unknown) => {
      console.error("[internal]", err instanceof Error ? err.message : String(err));
      if (!res.headersSent) {
        sendError(res, new AppError("INTERNAL", 500, ERROR_MESSAGES.internal));
      } else {
        res.end();
      }
    });
  });

  /**
   * Request limits (finding #1).
   * - The per-client limit is checked first: a client over its limit does not
   *   consume the server quota.
   * - `needsUpstream=false` (cache result): only the per-client limit is
   *   recorded; the server quota protects the upstream, not the cache.
   * - The server quota is taken last, only for requests that pass and
   *   will really call the source.
   */
  function checkRate(req: IncomingMessage, res: ServerResponse, needsUpstream: boolean): boolean {
    const key = clientKey(req);
    const waitClient = clientLimiter.take(key);
    if (waitClient > 0) {
      sendError(res, AppError.rateLimited(waitClient));
      return false;
    }
    if (!needsUpstream) return true;
    const waitServer = serverLimiter.take("server");
    if (waitServer > 0) {
      sendError(res, AppError.rateLimited(waitServer));
      return false;
    }
    return true;
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", "http://localhost");
    const method = req.method ?? "GET";

    if (method === "GET" && url.pathname === "/health") {
      sendJson(res, 200, { ok: true, source: deps.market.name });
      return;
    }

    if (method === "GET" && (url.pathname === "/" || url.pathname === "/index.html")) {
      const review = url.searchParams.get("review");
      // Finding #8: the review page exists only when enabled through env.
      const state = config.enableReviewPages && isReviewState(review) ? review : null;
      // Finding QA-1: only the local review page may be loaded in the /states iframe.
      sendHtml(
        res,
        200,
        renderHomePage(state),
        {},
        state === null ? {} : { "content-security-policy": homeCsp(true), "x-frame-options": "SAMEORIGIN" },
      );
      return;
    }

    if (config.enableReviewPages && method === "GET" && url.pathname === "/states") {
      // The review page uses inline <style> and a same-origin iframe.
      // Finding QA-1: headers go through overrides so the default CSP does not replace them.
      const statesHeaders: Record<string, string> = {
        "content-security-policy":
          "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; frame-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'self'",
        "x-frame-options": "SAMEORIGIN",
      };
      sendHtml(res, 200, renderStatesPage(), statesHeaders, statesHeaders);
      return;
    }

    if (config.enableReviewPages && method === "GET" && url.pathname === "/states.js") {
      res.writeHead(200, {
        "content-type": "text/javascript; charset=utf-8",
        "cache-control": "no-cache",
        ...SECURITY_HEADERS,
        "content-security-policy": "default-src 'none'",
      });
      res.end(reviewScript());
      return;
    }

    if (method === "GET" && (url.pathname === "/favicon.ico" || url.pathname === "/favicon.svg")) {
      const served = await serveStatic(staticRoot, "/favicon.svg", res);
      if (served) return;
    }

    if (method === "GET" && url.pathname.startsWith("/") && !url.pathname.startsWith("/api/")) {
      const served = await serveStatic(staticRoot, url.pathname, res);
      if (served) return;
    }

    if (url.pathname === "/api/claims") {
      if (method !== "GET") {
        res.writeHead(405, { allow: "GET", ...SECURITY_HEADERS });
        res.end();
        return;
      }
      const params = url.searchParams;
      const raw = {
        mint: params.get("mint") ?? undefined,
        start: params.get("start") ?? undefined,
        thresholdUsd: params.get("thresholdUsd") ?? undefined,
      };
      // Cheap validation first: a bad request does not consume quota (finding #1).
      try {
        validateClaimsQuery(raw, { now: deps.now ? deps.now() : Date.now() });
      } catch (err) {
        if (err instanceof AppError) return sendError(res, err);
        throw err;
      }
      if (!checkRate(req, res, !service.isCached(raw))) return;
      try {
        const result = await service.analyze(raw);
        sendJson(res, 200, result);
      } catch (err) {
        if (err instanceof AppError) return sendError(res, err);
        throw err;
      }
      return;
    }

    if (url.pathname === "/api/examples") {
      if (method !== "GET") {
        res.writeHead(405, { allow: "GET", ...SECURITY_HEADERS });
        res.end();
        return;
      }
      const key = url.searchParams.get("key") ?? "";
      const example = examples.find((e) => e.key === key);
      if (!example) {
        sendError(res, new AppError("VALIDATION_ERROR", 400, ERROR_MESSAGES.exampleUnknown));
        return;
      }
      if (!checkRate(req, res, !service.isCached(example))) return;
      try {
        const result = await service.analyze({ mint: example.mint, start: example.start, thresholdUsd: example.thresholdUsd });
        sendJson(res, 200, {
          key: example.key,
          name: example.name,
          mint: example.mint,
          start: example.start,
          thresholdUsd: example.thresholdUsd,
          result,
          error: null,
        });
      } catch (err) {
        if (err instanceof AppError) {
          // A failing example still sends its status so the UI can show the right error state.
          sendJson(res, 200, {
            key: example.key,
            name: example.name,
            mint: example.mint,
            start: example.start,
            thresholdUsd: example.thresholdUsd,
            result: null,
            error: { status: err.status, code: err.code, message: err.message },
          });
          return;
        }
        throw err;
      }
      return;
    }

    sendError(res, new AppError("VALIDATION_ERROR", 404, ERROR_MESSAGES.routeNotFound));
  }

  return { server, service };
}

/** Build the real dependencies from the configuration. */
export function buildDeps(config: AppConfig): AppDeps {
  const market =
    config.marketDataSource === "geckoterminal"
      ? createGeckoTerminalProvider()
      : createCoinGeckoProvider({ apiKey: config.coingeckoApiKey, keyType: config.coingeckoKeyType });
  const rpc: SolanaRpc = {
    // Finding #2: the Limiter signal (timeout) is passed on to the RPC.

    getMint: (mint, signal) => fetchMint(mint, { url: config.solanaRpcUrl, signal }),
  };
  return { config, market, rpc };
}
