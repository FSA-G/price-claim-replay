/**
 * In-memory cache with TTL and single-flight merging of concurrent requests.
 * Used for raw data keyed by mint|start (without the threshold) and for a short negative cache.
 */
export interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

export class TtlCache<T> {
  private readonly entries = new Map<string, CacheEntry<T>>();
  private readonly inflight = new Map<string, Promise<T>>();
  private readonly ttlMs: number;
  private readonly now: () => number;
  private readonly maxEntries: number;

  constructor(ttlMs: number, now: () => number = Date.now, maxEntries = 500) {
    if (ttlMs <= 0) throw new Error("ttlMs must be > 0");
    this.ttlMs = ttlMs;
    this.now = now;
    this.maxEntries = maxEntries;
  }

  get(key: string): T | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    if (this.now() >= entry.expiresAt) {
      this.entries.delete(key);
      return undefined;
    }
    return entry.value;
  }

  /** Store a value; ttlMs is optional for entries with a different lifetime (e.g. negative cache). */
  set(key: string, value: T, ttlMs?: number): void {
    if (this.entries.size >= this.maxEntries) this.evictExpired();
    const ttl = ttlMs !== undefined && ttlMs > 0 ? ttlMs : this.ttlMs;
    this.entries.set(key, { value, expiresAt: this.now() + ttl });
  }

  /**
   * Read from the cache, or run the loader once even when called concurrently.
   * A failing loader is not cached.
   */
  async getOrLoad(key: string, loader: () => Promise<T>): Promise<T> {
    const cached = this.get(key);
    if (cached !== undefined) return cached;
    const running = this.inflight.get(key);
    if (running) return running;
    const promise = loader()
      .then((value) => {
        this.set(key, value);
        return value;
      })
      .finally(() => {
        this.inflight.delete(key);
      });
    this.inflight.set(key, promise);
    return promise;
  }

  /** Tests: count active entries. */
  get size(): number {
    return this.entries.size;
  }

  private evictExpired(): void {
    const now = this.now();
    for (const [key, entry] of this.entries) {
      if (now >= entry.expiresAt) this.entries.delete(key);
    }
    if (this.entries.size >= this.maxEntries) {
      const oldest = this.entries.keys().next();
      if (!oldest.done) this.entries.delete(oldest.value);
    }
  }
}
