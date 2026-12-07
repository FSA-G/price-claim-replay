/** Tests for the new configuration (security findings #3, #8). */
import assert from "node:assert/strict";
import test from "node:test";
import { loadConfig } from "../config.js";

test("TRUST_PROXY_HOPS: defaults to 0 and accepts integers >= 0", () => {
  assert.equal(loadConfig({}).trustProxyHops, 0);
  assert.equal(loadConfig({ TRUST_PROXY_HOPS: "1" }).trustProxyHops, 1);
  assert.throws(() => loadConfig({ TRUST_PROXY_HOPS: "-1" }), /TRUST_PROXY_HOPS/);
  assert.throws(() => loadConfig({ TRUST_PROXY_HOPS: "1.5" }), /TRUST_PROXY_HOPS/);
  assert.throws(() => loadConfig({ TRUST_PROXY_HOPS: "abc" }), /TRUST_PROXY_HOPS/);
});

test("ENABLE_REVIEW_PAGES: default false, hanya nilai boolean dikenal", () => {
  assert.equal(loadConfig({}).enableReviewPages, false);
  assert.equal(loadConfig({ ENABLE_REVIEW_PAGES: "true" }).enableReviewPages, true);
  assert.equal(loadConfig({ ENABLE_REVIEW_PAGES: "1" }).enableReviewPages, true);
  assert.equal(loadConfig({ ENABLE_REVIEW_PAGES: "false" }).enableReviewPages, false);
  assert.throws(() => loadConfig({ ENABLE_REVIEW_PAGES: "mungkin" }), /ENABLE_REVIEW_PAGES/);
});
