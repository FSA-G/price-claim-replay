/** Static-asset serving (CSS, JS, icons) from the public folder. */
import fs from "node:fs/promises";
import path from "node:path";
import type { ServerResponse } from "node:http";

const TYPES: Record<string, string> = {
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".png": "image/png",
  ".webmanifest": "application/manifest+json",
};

/**
 * Shared security headers (finding #7).
 * HSTS only matters when served over HTTPS; it is harmless over local HTTP.
 */
export const SECURITY_HEADERS: Record<string, string> = {
  "content-security-policy":
    "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  "strict-transport-security": "max-age=31536000; includeSubDomains",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "x-frame-options": "DENY",
  "permissions-policy": "camera=(), microphone=(), geolocation=()",
  "cross-origin-opener-policy": "same-origin",
};

/**
 * CSP for the home page.
 * `embeddable` is only used by the local review page (`/?review=...` when
 * ENABLE_REVIEW_PAGES=true) so it can load in the /states iframe (finding QA-1).
 * Production still uses SECURITY_HEADERS (frame-ancestors 'none', XFO DENY).
 */
export function homeCsp(embeddable: boolean): string {
  if (!embeddable) return SECURITY_HEADERS["content-security-policy"]!;
  return "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'self'; frame-ancestors 'self'";
}

/** CSP for files opened directly (e.g. SVG), with no scripts or network loads. */
export const STATIC_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data:";

export interface StaticRoot {
  /** Absolute folder that holds the assets. */
  dir: string;
}

/** Prevent path traversal: only plain file names inside the public folder. */

export function resolveStatic(root: StaticRoot, urlPath: string): string | null {
  const clean = urlPath.replace(/^\/+/, "");
  if (clean === "" || clean.includes("..") || clean.includes("\\") || clean.includes("/")) return null;
  const full = path.resolve(root.dir, clean);
  const base = path.resolve(root.dir);
  if (!full.startsWith(base + path.sep)) return null;
  return full;
}

export async function serveStatic(root: StaticRoot, urlPath: string, res: ServerResponse): Promise<boolean> {
  const file = resolveStatic(root, urlPath);
  if (!file) return false;
  let content: Buffer;
  try {
    content = await fs.readFile(file);
  } catch {
    return false;
  }
  const type = TYPES[path.extname(file).toLowerCase()] ?? "application/octet-stream";
  const cache = urlPath.endsWith(".svg") ? "public, max-age=3600" : "public, max-age=300";
  res.writeHead(200, {
    "content-type": type,
    "content-length": content.length,
    "cache-control": cache,
    ...SECURITY_HEADERS,
    "content-security-policy": STATIC_CSP,
  });
  res.end(content);
  return true;
}
