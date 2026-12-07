/**
 * Price Claim Replay - check intra-hour price spike claims for Solana tokens.
 * API contract: see API-CONTRACT.md in the app folder.
 */
export * from "./types.js";
export { loadConfig } from "./config.js";
export type { AppConfig } from "./config.js";
export { AppError, UpstreamError, shortErrorCode } from "./errors.js";
export { validateClaimsQuery, isInWindow } from "./lib/validate.js";
export { TtlCache } from "./lib/cache.js";
export { Limiter, FixedWindowRateLimiter } from "./lib/limits.js";
export { decideVerdict, selectPools, summarizePool, failedPoolResult } from "./lib/evidence.js";
export { ClaimService } from "./services/claims.js";
export {
  createCoinGeckoProvider,
  createGeckoTerminalProvider,
  parseOhlcvRow,
  normalizeCandles,
} from "./connectors/marketData.js";
export type { MarketDataProvider } from "./connectors/marketData.js";
export { fetchMint } from "./connectors/solanaRpc.js";
export type { SolanaRpc } from "./connectors/solanaRpc.js";
export { createApp, buildDeps } from "./server/app.js";
export type { AppDeps } from "./server/app.js";
export { buildReportView, buildSlots, buildSummaryText, formatUsd, formatUtcShort } from "./web/report.js";
export type { ReportView, PoolView } from "./web/report.js";
export { EXAMPLES } from "./web/examples.js";
export type { ExampleCase } from "./web/examples.js";
