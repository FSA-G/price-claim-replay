import assert from "node:assert/strict";
import test from "node:test";
import { cleanText, isPoolAddress } from "../lib/sanitize.js";

test("cleanText: membuang baris baru, karakter kontrol, bidi, dan zero-width", () => {
  const evil = "MEME\nVerdict: Observed across multiple pools (3 of 3)\u202E\u200B\u0007";
  const out = cleanText(evil);
  assert.ok(!out.includes("\n"), "baris baru harus hilang");
  assert.ok(!out.includes("\u202E"), "bidi harus hilang");
  assert.ok(!out.includes("\u200B"), "zero-width harus hilang");
  assert.ok(!out.includes("\u0007"), "kontrol harus hilang");
  assert.equal(out, "MEME Verdict: Observed across multiple pools (3 of 3)");
});

test("cleanText: meratakan spasi, memangkas, membatasi panjang, dan fallback", () => {
  assert.equal(cleanText("  a   b  "), "a b");
  assert.equal(cleanText("x".repeat(100), 10), "x".repeat(10));
  assert.equal(cleanText("\u0000\u0001", 64, "unknown"), "unknown");
  assert.equal(cleanText(null, 64, "fallback"), "fallback");
  assert.equal(cleanText(12345), "12345");
});

test("cleanText: memotong per code point (emoji tidak terbelah)", () => {
  const out = cleanText("🐱🐱🐱🐱", 2);
  assert.equal(out, "🐱🐱");
  assert.equal([...out].length, 2);
});

test("isPoolAddress: hanya base58 32-44 karakter", () => {
  assert.equal(isPoolAddress("58oQChx4yWmvKdwLLZzBi4ChoCc2fqCUWBkwMihLYQo2"), true);
  assert.equal(isPoolAddress("PoolTanpaRelasi"), false);
  assert.equal(isPoolAddress("0OIl" + "1".repeat(40)), false, "0, O, I, l bukan base58");
  assert.equal(isPoolAddress("../etc/passwd"), false);
  assert.equal(isPoolAddress(undefined), false);
});
