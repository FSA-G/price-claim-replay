/** Server entry point. */
import { loadConfig } from "../config.js";
import { buildDeps, createApp } from "./app.js";

/** HTTP request timeout (finding #2): a slow client does not hold a connection. */
const REQUEST_TIMEOUT_MS = 30_000;
const HEADERS_TIMEOUT_MS = 10_000;

function main(): void {
  let config;
  try {
    config = loadConfig();
  } catch (err) {
    console.error("Invalid configuration:", err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
  const deps = buildDeps(config);
  const { server } = createApp(deps);
  server.requestTimeout = REQUEST_TIMEOUT_MS;
  server.headersTimeout = HEADERS_TIMEOUT_MS;
  server.listen(config.port, () => {
    console.log(`Price Claim Replay listening on http://127.0.0.1:${config.port} (source: ${deps.market.name})`);
  });
  const shutdown = (signal: string): void => {
    console.log(`Received ${signal}, shutting down.`);
    server.close(() => process.exit(0));
  };
  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}

main();
