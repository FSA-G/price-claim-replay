/** Runtime configuration read from environment variables. No secret values live here. */
import type { Attribution } from "./types.js";

export interface AppConfig {
  port: number;
  marketDataSource: "coingecko" | "geckoterminal";
  coingeckoApiKey: string;
  coingeckoKeyType: "pro" | "demo";
  solanaRpcUrl: string;
  rateLimitPerClientPerMin: number;
  rateLimitServerPerMin: number;
  /** Number of trusted reverse-proxy hops when reading X-Forwarded-For (finding #3). 0 = use the socket address. */
  trustProxyHops: number;
  /** Expose the /states review page and ?review= mode (finding #8). Defaults to false. */
  enableReviewPages: boolean;
  upstreamMaxConcurrent: number;
  upstreamTimeoutMs: number;
  claimsCacheTtlMs: number;
  attribution: Attribution;
}

const SOLANA_PUBLIC_RPC = "https://api.mainnet-beta.solana.com";

function num(name: string, raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw.trim() === "") return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) {
    throw new Error(`Variabel ${name} harus angka positif, bukan "${raw}".`);
  }
  return n;
}

/** Integer >= 0 (used for TRUST_PROXY_HOPS). */
function count(name: string, raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw.trim() === "") return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0) {
    throw new Error(`Variabel ${name} harus bilangan bulat >= 0, bukan "${raw}".`);
  }
  return n;
}

/** Absolute https URL from env; anything else is rejected (security info finding I2). */
function httpsUrl(name: string, raw: string | undefined, fallback: string): string {
  const url = (raw ?? fallback).trim();
  if (!/^https:\/\//i.test(url)) throw new Error(`Variabel ${name} harus URL https://, bukan "${raw}".`);
  return url;
}

/** Boolean from env: "1", "true", "yes", "on" (case-insensitive). */function bool(name: string, raw: string | undefined, fallback: boolean): boolean {
  if (raw === undefined || raw.trim() === "") return fallback;
  const v = raw.trim().toLowerCase();
  if (["1", "true", "yes", "on"].includes(v)) return true;
  if (["0", "false", "no", "off"].includes(v)) return false;
  throw new Error(`Variabel ${name} harus true/false, bukan "${raw}".`);
}

/**
 * Read configuration from process.env.
 * Throws an error with a clear message when a value is invalid.
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const source = (env.MARKET_DATA_SOURCE ?? "coingecko").trim().toLowerCase();
  if (source !== "coingecko" && source !== "geckoterminal") {
    throw new Error('MARKET_DATA_SOURCE harus "coingecko" atau "geckoterminal".');
  }
  const keyType = (env.COINGECKO_KEY_TYPE ?? "pro").trim().toLowerCase();
  if (keyType !== "pro" && keyType !== "demo") {
    throw new Error('COINGECKO_KEY_TYPE harus "pro" atau "demo".');
  }
  return {
    port: num("PORT", env.PORT, 3000),
    marketDataSource: source,
    coingeckoApiKey: (env.COINGECKO_API_KEY ?? "").trim(),
    coingeckoKeyType: keyType,
    solanaRpcUrl: (env.SOLANA_RPC_URL ?? "").trim() || SOLANA_PUBLIC_RPC,
    rateLimitPerClientPerMin: num("RATE_LIMIT_PER_CLIENT_PER_MIN", env.RATE_LIMIT_PER_CLIENT_PER_MIN, 30),
    rateLimitServerPerMin: num("RATE_LIMIT_SERVER_PER_MIN", env.RATE_LIMIT_SERVER_PER_MIN, 120),
    trustProxyHops: count("TRUST_PROXY_HOPS", env.TRUST_PROXY_HOPS, 0),
    enableReviewPages: bool("ENABLE_REVIEW_PAGES", env.ENABLE_REVIEW_PAGES, false),
    upstreamMaxConcurrent: num("UPSTREAM_MAX_CONCURRENT", env.UPSTREAM_MAX_CONCURRENT, 3),
    upstreamTimeoutMs: num("UPSTREAM_TIMEOUT_MS", env.UPSTREAM_TIMEOUT_MS, 8000),
    claimsCacheTtlMs: num("CLAIMS_CACHE_TTL_MS", env.CLAIMS_CACHE_TTL_MS, 5 * 60 * 1000),
    attribution: {
      text: (env.ATTRIBUTION_TEXT ?? "Data by Coingecko API").trim(),
      url: httpsUrl("ATTRIBUTION_URL", env.ATTRIBUTION_URL, "https://www.coingecko.com/en/api"),
    },
  };
}
