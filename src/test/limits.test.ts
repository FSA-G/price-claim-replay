import assert from "node:assert/strict";
import test from "node:test";
import { TtlCache } from "../lib/cache.js";
import { FixedWindowRateLimiter, Limiter } from "../lib/limits.js";

test("TtlCache: menyimpan sampai TTL lalu kedaluwarsa", () => {
  let now = 0;
  const cache = new TtlCache<number>(1000, () => now);
  cache.set("a", 1);
  assert.equal(cache.get("a"), 1);
  now = 999;
  assert.equal(cache.get("a"), 1);
  now = 1000;
  assert.equal(cache.get("a"), undefined);
});

test("TtlCache: single-flight, loader hanya sekali walau bersamaan", async () => {
  const cache = new TtlCache<number>(1000);
  let calls = 0;
  const loader = async (): Promise<number> => {
    calls += 1;
    await new Promise((r) => setTimeout(r, 20));
    return 42;
  };
  const [a, b] = await Promise.all([cache.getOrLoad("k", loader), cache.getOrLoad("k", loader)]);
  assert.equal(a, 42);
  assert.equal(b, 42);
  assert.equal(calls, 1);
});

test("TtlCache: a failing loader is not cached", async () => {
  const cache = new TtlCache<number>(1000);
  let calls = 0;
  await assert.rejects(cache.getOrLoad("k", async () => {
    calls += 1;
    throw new Error("x");
  }));
  await cache.getOrLoad("k", async () => {
    calls += 1;
    return 7;
  });
  assert.equal(calls, 2);
  assert.equal(cache.get("k"), 7);
});

test("Limiter: tidak lebih dari max panggilan bersamaan", async () => {
  const limiter = new Limiter(3, 1000);
  let active = 0;
  let peak = 0;
  const jobs = Array.from({ length: 10 }, () =>
    limiter.run(async () => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 5));
      active -= 1;
    }),
  );
  await Promise.all(jobs);
  assert.ok(peak <= 3, `peak ${peak} > 3`);
});

test("Limiter: timeout membatalkan signal", async () => {
  const limiter = new Limiter(1, 30);
  await assert.rejects(
    limiter.run(
      (signal) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
        }),
    ),
  );
});

test("FixedWindowRateLimiter: menolak setelah batas, reset setelah jendela", () => {
  let now = 0;
  const rl = new FixedWindowRateLimiter(2, 60_000);
  assert.equal(rl.take("ip", now), 0);
  assert.equal(rl.take("ip", now), 0);
  assert.ok(rl.take("ip", now) > 0);
  now = 60_000;
  assert.equal(rl.take("ip", now), 0);
  assert.equal(rl.take("ip", now), 0);
  assert.equal(rl.take("lain", now), 0);
});

test("Limiter: fn yang mengabaikan signal tetap dilepas setelah timeout (temuan #2)", async () => {
  const limiter = new Limiter(1, 40);
  const stuck = limiter.run(() => new Promise<void>(() => {})); // tidak pernah selesai
  const started = Date.now();
  await assert.rejects(stuck, (err: unknown) => (err as { code?: string }).code === "TIMEOUT");
  assert.ok(Date.now() - started < 1000);
  // The slot must be free again: the next call completes.
  assert.equal(await limiter.run(async () => "ok"), "ok");
  assert.equal(limiter.pending, 0);
});

test("Limiter: signal abort diteruskan ke fn saat timeout", async () => {
  const limiter = new Limiter(1, 30);
  let aborted = false;
  await assert.rejects(
    limiter.run(
      (signal) =>
        new Promise<void>((_resolve, reject) => {
          signal.addEventListener("abort", () => {
            aborted = true;
            reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
          });
        }),
    ),
  );
  assert.equal(aborted, true);
});

test("Limiter: antrean terbatas -> BUSY, bukan menggantung (temuan #2)", async () => {
  const limiter = new Limiter(1, 120, { maxQueue: 1 });
  const blocker = limiter.run(() => new Promise<void>(() => {}));
  const blockerOutcome = assert.rejects(blocker, (err: unknown) => (err as { code?: string }).code === "TIMEOUT");
  const queued = limiter.run(async () => "queued");
  const queuedOutcome = assert.rejects(queued, (err: unknown) => (err as { code?: string }).code === "TIMEOUT");
  assert.equal(limiter.pending, 1);
  await assert.rejects(limiter.run(async () => "third"), (err: unknown) => (err as { code?: string }).code === "BUSY");
  // The blocker never finishes: the slot is released on timeout; queued waiters time out too and do not hang.
  await Promise.all([blockerOutcome, queuedOutcome]);
  assert.equal(limiter.pending, 0);
});

test("Limiter: menunggu slot melebihi timeout -> TIMEOUT", async () => {
  const limiter = new Limiter(1, 40);
  const blocker = limiter.run(() => new Promise<void>(() => {}));
  await assert.rejects(limiter.run(async () => "x"), (err: unknown) => (err as { code?: string }).code === "TIMEOUT");
  await assert.rejects(blocker);
});

