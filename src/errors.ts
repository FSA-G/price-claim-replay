/**
 * Application error with a stable code and an HTTP status.
 * Messages for clients must be safe (no vendor details, internal URLs, or keys).
 */
export type AppErrorCode =
  | "VALIDATION_ERROR"
  | "MINT_NOT_FOUND"
  | "RATE_LIMITED"
  | "UPSTREAM_UNAVAILABLE"
  | "INTERNAL";

/** English error message for clients (finding QA-2: the UI is in English). */
export const ERROR_MESSAGES = {
  validation: "Invalid request parameters.",
  mintNotFound: "No SPL Token or Token-2022 mint account was found for this address on Solana mainnet.",
  rateLimited: "Too many requests. Try again shortly.",
  poolSamplingFailed: "Initial pool sampling failed. Try again later.",
  mintVerificationFailed: "Solana mint verification failed. Try again later.",
  exampleUnknown: "Unknown curated example.",
  routeNotFound: "Route not found.",
  internal: "An internal error occurred.",
} as const;

export class AppError extends Error {
  readonly code: AppErrorCode;
  readonly status: number;
  readonly details: Record<string, string> | undefined;
  readonly retryAfterSec: number | undefined;

  constructor(
    code: AppErrorCode,
    status: number,
    message: string,
    options: { details?: Record<string, string>; retryAfterSec?: number; cause?: unknown } = {},
  ) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = "AppError";
    this.code = code;
    this.status = status;
    this.details = options.details;
    this.retryAfterSec = options.retryAfterSec;
  }

  static validation(details: Record<string, string>): AppError {
    return new AppError("VALIDATION_ERROR", 400, ERROR_MESSAGES.validation, { details });
  }

  static mintNotFound(): AppError {
    return new AppError("MINT_NOT_FOUND", 404, ERROR_MESSAGES.mintNotFound);
  }

  static rateLimited(retryAfterSec: number): AppError {
    return new AppError("RATE_LIMITED", 429, ERROR_MESSAGES.rateLimited, { retryAfterSec });
  }

  static upstreamUnavailable(message: string = ERROR_MESSAGES.poolSamplingFailed, cause?: unknown): AppError {
    return new AppError("UPSTREAM_UNAVAILABLE", 503, message, { cause });
  }
}

/** Short error code recorded in sources[] without leaking vendor content. */
export function shortErrorCode(err: unknown): string {
  if (err instanceof UpstreamError) return err.code;
  if (err instanceof AppError) return err.code;
  if (err instanceof Error && err.name === "AbortError") return "TIMEOUT";
  return "UPSTREAM_ERROR";
}

/** Error from an external source (RPC/CoinGecko) with a short code. */
export class UpstreamError extends Error {
  readonly code: string;
  readonly status: number | null;

  constructor(code: string, message: string, status: number | null = null, cause?: unknown) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = "UpstreamError";
    this.code = code;
    this.status = status;
  }
}
