/**
 * Upstream request limiter: at most N concurrent calls,
 * a timeout per call, and a bounded queue.
 *
 * Security finding #2: the queue used to be unbounded, and a slot was only released after
 * fn finished on its own (an fn that ignored the signal froze the limiter).
 * Now: the queue is bounded, the wait for a slot is bounded by the timeout, and a slot
 * is released as soon as the timeout fires even if fn has not finished.
 */
import { UpstreamError } from "../errors.js";

export interface LimiterOptions {
  /** Maximum queue length; anything beyond it is rejected at once with BUSY. Defaults to max * 4. */
  maxQueue?: number;
}

export class Limiter {
  private readonly max: number;
  private readonly timeoutMs: number;
  private readonly maxQueue: number;
  private active = 0;
  private readonly queue: Array<() => void> = [];

  constructor(max: number, timeoutMs: number, options: LimiterOptions = {}) {
    if (max < 1) throw new Error("max must be >= 1");
    if (timeoutMs < 1) throw new Error("timeoutMs must be >= 1");
    this.max = max;
    this.timeoutMs = timeoutMs;
    this.maxQueue = options.maxQueue ?? max * 4;
    if (this.maxQueue < 0) throw new Error("maxQueue must be >= 0");
  }

  /**
   * Run fn once a slot is free.
   * - Queue full -> UpstreamError BUSY.
   * - Waiting for a slot > timeoutMs -> UpstreamError TIMEOUT.
   * - fn runs > timeoutMs -> signal aborted, UpstreamError TIMEOUT, slot released.
   */
  async run<T>(fn: (signal: AbortSignal) => Promise<T>): Promise<T> {
    if (this.queue.length >= this.maxQueue && this.active >= this.max) {
      throw new UpstreamError("BUSY", "Server is busy.", null);
    }
    await this.acquire();
    const controller = new AbortController();
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new UpstreamError("TIMEOUT", "The source took too long to answer.", null));
      }, this.timeoutMs);
    });
    try {
      return await Promise.race([fn(controller.signal), timeout]);
    } finally {
      if (timer) clearTimeout(timer);
      this.release();
    }
  }

  private acquire(): Promise<void> {
    if (this.active < this.max) {
      this.active += 1;
      return Promise.resolve();
    }
    return new Promise<void>((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        const idx = this.queue.indexOf(entry);
        if (idx >= 0) this.queue.splice(idx, 1);
        reject(new UpstreamError("TIMEOUT", "Waiting for a source slot took too long.", null));
      }, this.timeoutMs);
      const entry = (): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.active += 1;
        resolve();
      };
      this.queue.push(entry);
    });
  }

  private release(): void {
    this.active -= 1;
    const next = this.queue.shift();
    if (next) next();
  }

  get pending(): number {
    return this.queue.length;
  }
}

/** Fixed time window per key (e.g. a client IP or "server"). */
export class FixedWindowRateLimiter {
  private readonly limit: number;
  private readonly windowMs: number;
  private readonly hits = new Map<string, { count: number; resetAt: number }>();

  constructor(limit: number, windowMs = 60_000) {
    this.limit = limit;
    this.windowMs = windowMs;
  }

  /**
   * Check without recording: return 0 when still allowed, or the seconds to wait.
   * Used to decide whether a request can be served from the cache
   * before it consumes quota.
   */
  peek(key: string, now = Date.now()): number {
    const entry = this.hits.get(key);
    if (!entry || now >= entry.resetAt) return 0;
    if (entry.count >= this.limit) return Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
    return 0;
  }

  /** Record one request. Return 0 when allowed, or the seconds to wait when rejected. */
  take(key: string, now = Date.now()): number {
    const entry = this.hits.get(key);
    if (!entry || now >= entry.resetAt) {
      this.hits.set(key, { count: 1, resetAt: now + this.windowMs });
      this.prune(now);
      return 0;
    }
    if (entry.count >= this.limit) {
      return Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
    }
    entry.count += 1;
    return 0;
  }

  /** Drop expired entries so the map does not grow without bound. */

  private prune(now: number): void {
    if (this.hits.size < 1000) return;
    for (const [key, entry] of this.hits) {
      if (now >= entry.resetAt) this.hits.delete(key);
    }
  }
}
