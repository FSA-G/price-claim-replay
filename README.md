# Price Claim Replay

Check Solana price claims against historical data.

Price Claim Replay is a read-only workbench for the **Coingecko API x Solana** hackathon (Analytics, Data & Media
track). Paste a Solana mint, a completed 60-minute UTC window, and a claimed USD price. The app verifies the mint on
Solana mainnet, samples up to three eligible pools from the Coingecko onchain API, reads 5-minute USD OHLCV candles,
and returns one of four evidence verdicts with links to every source. No account, wallet connection, or swap.

Built for editors, community analysts, and creators who need to check an intrahour price claim about a small Solana
token before they publish it.

![Multi-pool verdict, dark mode](docs/dark-multi-pool.png)

More views of the Solana-theme UI: [limited evidence, dark mode](docs/dark-limited-evidence.png),
[threshold not observed, light mode](docs/light-threshold-not-observed.png),
[OHLC chart with the price tooltip open](docs/chart-tooltip-320.png).
The screenshots show the running app (dark mode default, light theme from the header toggle) on 7 Dec 2026 with the
public GeckoTerminal endpoint; the verdict views use labeled design fixtures served by `/?review=<state>` (only with
`ENABLE_REVIEW_PAGES=true`).

> Data by [Coingecko API](https://www.coingecko.com/en/api)

## How it works

1. Enter a mint address, the start of a completed 60-minute window aligned to 5 minutes (UTC, within the last
   30 days), and a USD threshold per token. Or pick one of the curated live examples.
2. The server checks on Solana mainnet that the address is an SPL Token or Token-2022 mint.
3. It picks up to three pools for that mint that existed at the window start, ranked by `reserve_in_usd`.
4. It reads 5-minute USD candles for the requested mint in each pool and counts only candles inside the window.
5. It returns a verdict:

| Verdict | Meaning |
|---|---|
| **Observed across multiple pools** | At least two evaluable pools printed a `high` at or above the threshold. |
| **Observed in one pool** | Exactly one evaluable pool reached the threshold. |
| **Threshold not observed in sample** | No evaluable pool reached the threshold. |
| **Limited evidence** | Fewer than two pools are evaluable, or a source failed, so the sample is incomplete. |

A verdict covers only the sampled pools during that hour. Candles show observed historical prices at 5-minute
resolution; they do not promise an execution price or prove a claim across the whole market.

## How Coingecko API is used

1. **Pool discovery** — `GET /onchain/networks/solana/tokens/{mint}/pools` (page 1). The app keeps pools that
   involve the requested mint, were created at or before the window start, and ranks them by `reserve_in_usd`.
   The top three become the sample.
2. **Candles** — `GET /onchain/networks/solana/pools/{pool}/ohlcv/minute` with `aggregate=5`, `currency=usd`,
   `token={mint}`, `include_empty_intervals=false`, `before_timestamp=end-1`, `limit=24`. Only candles inside
   `[start, end)` count; empty intervals are never interpolated. A pool is evaluable with at least 3 valid candles
   (volume > 0), and a cross-pool verdict needs at least 2 evaluable pools.
3. **Data credit** — every pool card, the footer, and the copied evidence summary carry the linked attribution
   "Data by Coingecko API" (`https://www.coingecko.com/en/api`).
4. **Key handling** — `COINGECKO_API_KEY` (Pro or Demo) is read from the environment only; the repository ships
   `.env.example` placeholders. Without a key, `MARKET_DATA_SOURCE=geckoterminal` uses the public GeckoTerminal
   endpoint, which returns the same OHLCV shape. Raw upstream data is cached for 5 minutes per `mint|start`; the
   threshold is not part of the key and is re-evaluated from the cached data, so repeated thresholds on the same
   window cost one upstream call. Only genuine source outages are briefly remembered (`MINT_NOT_FOUND` 5 minutes,
   `UPSTREAM_UNAVAILABLE` 30 seconds); `BUSY`/`TIMEOUT` caused by local load is never cached.

## How Solana is used

1. **Mint identity** — `getAccountInfo` on Solana mainnet (`encoding=jsonParsed`, `commitment=finalized`, read-only)
   confirms that the address is an SPL Token or Token-2022 mint and records its owner program, decimals, and the
   finalized slot of the read.
2. **No writes** — the app never signs, sends, or simulates a transaction; it holds no private key and asks for no
   wallet.
3. **Evidence links** — the mint links to Solana Explorer, and each sampled pool links to its GeckoTerminal page, so
   a reader can re-check every number by hand.

## Run locally

Requires Node.js 20.11 or newer. There are no runtime dependencies; `npm install` only fetches TypeScript and Node
types for the build.

```bash
npm install
npm run build
cp .env.example .env        # then fill in values; never commit .env
npm start                   # http://127.0.0.1:3000
```

The server reads plain environment variables (it does not load `.env` by itself). Quick start without a key:

```bash
MARKET_DATA_SOURCE=geckoterminal npm start            # macOS / Linux
$env:MARKET_DATA_SOURCE="geckoterminal"; npm start    # Windows PowerShell
```

The public GeckoTerminal endpoint has a low rate limit; use a Coingecko Pro or Demo key for anything beyond a quick
look.

Other commands:

```bash
npm test                                   # build + 147 tests (2 live tests skipped unless LIVE_TESTS=1)
node dist/scripts/probe.js <mint> <startIsoUtc> <thresholdUsd>
```

### Run with Docker

```bash
docker build -t price-claim-replay .
docker run --rm -p 3000:3000 -e MARKET_DATA_SOURCE=geckoterminal price-claim-replay
```

Pass a real key at runtime with `-e COINGECKO_API_KEY=...` or `--env-file .env`; it is never baked into the image.
The image runs as a non-root user and has a `HEALTHCHECK` on `GET /health`.

## Configuration

See [`.env.example`](.env.example) for every variable with comments.

| Variable | Default | Notes |
|---|---|---|
| `PORT` | `3000` | HTTP port. |
| `MARKET_DATA_SOURCE` | `coingecko` | `coingecko` (needs a key) or `geckoterminal` (public, no key). |
| `COINGECKO_API_KEY` | empty | **Secret.** Pro or Demo key; set it from your secret store. |
| `COINGECKO_KEY_TYPE` | `pro` | `pro` or `demo` (selects the request header). |
| `SOLANA_RPC_URL` | public mainnet RPC | **Secret** if the provider URL embeds a key. |
| `RATE_LIMIT_PER_CLIENT_PER_MIN` / `RATE_LIMIT_SERVER_PER_MIN` | `30` / `120` | Request limits. |
| `TRUST_PROXY_HOPS` | `0` | Trusted proxy hops for `X-Forwarded-For`. `0` = socket address. Fly.io: `2`. Railway: `1`. Render: measure first. |
| `UPSTREAM_MAX_CONCURRENT` / `UPSTREAM_TIMEOUT_MS` | `3` / `8000` | Upstream concurrency and timeout. |
| `CLAIMS_CACHE_TTL_MS` | `300000` | Cache of raw upstream data per `mint|start` (the threshold is not part of the key). |
| `ENABLE_REVIEW_PAGES` | `false` | Design review pages `/states` and `/?review=`. Keep `false` in production. |

## API

| Endpoint | Description |
|---|---|
| `GET /` | Web app. |
| `GET /health` | `200 {"ok":true,"source":"coingecko"}` |
| `GET /api/claims?mint=…&start=…&thresholdUsd=…` | Verdict, sampled pools, candles, sources, `observedAtUtc`, `rpcSlot`, `warnings[]`, attribution. |
| `GET /api/examples?key=<key>` | Re-runs a curated live example. |

Errors: `400` invalid input (including a start time not aligned to 5 minutes), `404` SPL mint not found, `429` rate
limited, `503` mint check or initial sampling failed. If only some pools fail after the sample is formed, the
response is `200` with **Limited evidence** and the affected pools are marked. The full contract (in Indonesian) is in
[`API-CONTRACT.md`](API-CONTRACT.md).

## Project structure

```text
public/                 static assets: styles.css, app.js, logo, favicon, Open Graph image
src/
  config.ts, errors.ts, types.ts
  connectors/           solanaRpc.ts (getAccountInfo), marketData.ts (Coingecko + GeckoTerminal)
  lib/                  validate, evidence rules, cache, limits, sanitize, warnings
  services/claims.ts    mint check -> pool sample -> OHLCV -> verdict
  server/               HTTP server and routes, static files, entry point
  web/                  HTML page, UI copy, report view model, chart, curated examples
  test/                 node:test suites
Dockerfile, fly.toml    container image and Fly.io config
```

## Testing and security

- `npm test`: 147 tests, 145 passed, 0 failed, 2 skipped (live tests need `LIVE_TESTS=1`).
- Independent QA pass: end-to-end checks of the curated examples, all 10 UI states, the copy button, and layouts at
  375 px (mobile) and 1280 px (desktop) with no horizontal overflow.
- Independent security review: per-client and server rate limits, timeouts on every upstream call, bounded queues,
  input validation, sanitized vendor text, strict security headers (CSP, HSTS, `frame-ancestors 'none'`), no secrets
  in code, and a secret scan of the repository before publishing.

## Limitations

- Curated examples replay live data from 5–7 Dec 2026. Inputs are limited to the last 30 days, so these examples
  stop working after early January 2027.
- A mint on the quote side of a pool is covered by unit tests but was not found in the sampled real data.
- Per-pool reserve is not part of the response; the UI shows `n/a` and notes that reserve only selects the sample.
- Rate limits and cache live in memory, so run a single instance.

## Built during the hackathon

All code in this repository was written for the Coingecko API x Solana hackathon, starting 1 Dec 2026. It is a
new project, not a fork of a starter kit.

## Attribution and license

Market data: **Data by [Coingecko API](https://www.coingecko.com/en/api)**. Coingecko and GeckoTerminal are
trademarks of their owners; this project is not affiliated with or endorsed by Coingecko. Mint data comes from
Solana mainnet RPC.

Code released under the [MIT License](LICENSE).
