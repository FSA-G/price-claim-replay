# API Contract - Price Claim Replay

Contract version: 0.1 (Task 2, 8-9 Dec 2026). All times are ISO-8601 UTC with a `Z` suffix.

## Overview

| Interface | Method | Success status |
|---|---|---|
| `GET /` | GET | `200` app (HTML). `?review=<state>` shows a state preview for QA. |
| `GET /states` | GET | `200` review page with the 10 UI states and labelled sample data. |
| `GET /health` | GET | `200` `{ "ok": true, "source": "coingecko" \| "geckoterminal" }` |
| `GET /api/claims?mint=…&start=…&thresholdUsd=…` | GET | `200` `ClaimsResponse` |
| `GET /api/examples?key=<key>` | GET | `200` `{ key, name, mint, start, thresholdUsd, result, error }` |

The **Data by Coingecko API** attribution must appear on every view that carries market data; its text and URL are also returned in every `200` response under the `attribution` field.

## `GET /api/claims`

### Parameters

| Name | Type | Rule |
|---|---|---|
| `mint` | string | Base58 address, 32-44 characters (SPL Token or Token-2022). |
| `start` | string | Start of a 60-minute window, ISO UTC, exactly on a 5-minute step (minutes 00, 05, …, 55). The window must **already be complete** (`start + 60 minutes <= now`) and `start` must be no older than **30 days**. |
| `thresholdUsd` | string/number | A number > 0 with at most 12 decimal places, no scientific notation. |

### `200` response

```json
{
  "mint": "So11111111111111111111111111111111111111112",
  "startUtc": "2026-12-05T13:00:00.000Z",
  "endUtc": "2026-12-05T14:00:00.000Z",
  "thresholdUsd": 150,
  "status": "observed_single_pool",
  "limitedReason": null,
  "pools": [
    {
      "address": "58oQChx4yWmvKdwLLZzBi4ChoCc2fqCUWBkwMihLYQo2",
      "dex": "raydium",
      "name": "SOL / USDC",
      "poolUrl": "https://www.geckoterminal.com/solana/pools/58oQChx4yWmvKdwLLZzBi4ChoCc2fqCUWBkwMihLYQo2",
      "outcome": "ok",
      "candleCount": 12,
      "highestHighUsd": 158.42,
      "highestHighAtUtc": "2026-12-05T13:35:00.000Z",
      "thresholdReached": true,
      "errorCode": null,
      "candles": [
        { "timestampSec": 1796470800, "open": 150.1, "high": 152.0, "low": 149.8, "close": 151.4, "volumeUsd": 182345.2 }
      ]
    }
  ],
  "sources": [
    {
      "name": "solana_rpc",
      "url": "https://explorer.solana.com/address/So11111111111111111111111111111111111111112",
      "status": 200,
      "ok": true,
      "fetchedAtUtc": "2026-12-07T10:22:05.000Z",
      "errorCode": null
    }
  ],
  "observedAtUtc": "2026-12-07T10:22:06.000Z",
  "rpcSlot": 478551243,
  "mintVerification": {
    "mint": "So11111111111111111111111111111111111111112",
    "ownerProgram": "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
    "tokenProgram": "spl-token",
    "decimals": 9,
    "slot": 478551243,
    "commitment": "finalized",
    "explorerUrl": "https://explorer.solana.com/address/So11111111111111111111111111111111111111112",
    "observedAtUtc": "2026-12-07T10:22:05.000Z"
  },
  "warnings": [{ "code": "FEWER_THAN_THREE_POOLS", "count": 2 }],
  "attribution": { "text": "Data by Coingecko API", "url": "https://www.coingecko.com/en/api" },
  "method": "…method and evidence-limits text…"
}
```

The values above show the **shape only**, not real data.

#### Fields

- `status`: `observed_multi_pool` (>=2 pools reached the threshold), `observed_single_pool` (1 pool), `not_observed_in_sample` (0 pools), `limited_evidence` (fewer than 2 pools can be judged, or a source failed).
- `limitedReason`: `fewer_than_two_pools` | `upstream_failure` | `partial_pool_failure` | `null`.
- `pools[].outcome`: `ok` | `insufficient_coverage` (<3 valid candles) | `error` (failed after the sample was formed).
- `pools[].candles`: only candles inside the window, and only when `outcome = ok`.
- `sources[].url` holds the public source or Explorer URL; for a failed call `url` is empty and only a short `errorCode` is recorded.
- The response carries no raw URLs from the input, no secret headers, and no vendor error messages.
- `warnings[]` holds **stable codes** (not sentences), because the English UI maps each code to its own text: `NO_ELIGIBLE_POOLS` (no pool existed before the window start), `FEWER_THAN_THREE_POOLS` (with `count` = number of selected pools), `POOL_FETCH_FAILED` (pool details are in `pools[]` with `outcome = "error"`).

### Error codes

Every error uses the shape below. `message` and `details` are in English (the UI shows text derived from the code, never the raw server message):

```json
{ "error": { "code": "VALIDATION_ERROR", "message": "…", "details": { "start": "…" }, "retryAfterSec": 12 } }
```

| HTTP | `code` | Condition |
|---|---|---|
| 400 | `VALIDATION_ERROR` | A parameter is wrong; `details` names the failing field. |
| 404 | `MINT_NOT_FOUND` | The account does not exist or is not an SPL/Token-2022 mint. |
| 404 | `VALIDATION_ERROR` | Route not found (`message`: "Route not found."). |
| 429 | `RATE_LIMITED` | Per-client or total server limit; `Retry-After` header. |
| 503 | `UPSTREAM_UNAVAILABLE` | Mint verification or the initial pool sample failed. |
| 500 | `INTERNAL` | Unexpected error. |

A per-pool failure **after** the sample was formed does not produce a 503; the response stays `200` with `status = limited_evidence` and the affected pool marked `outcome = error`.

## Data sources

| Source | Use |
|---|---|
| CoinGecko Pro/Demo `/onchain/networks/solana/tokens/{mint}/pools` | First page of the pool list: address, DEX, creation time, token relationships, `reserve_in_usd`. |
| CoinGecko Pro/Demo `/onchain/networks/solana/pools/{pool}/ohlcv/minute` | Five-minute USD candles for the requested mint: `aggregate=5`, `currency=usd`, `token={mint}`, `include_empty_intervals=false`, `before_timestamp=end−1`, `limit=24`. Filtered again to `[start, end)`. |
| Public GeckoTerminal `/api/v2/...` | Same response shape and OHLCV format; used when `MARKET_DATA_SOURCE=geckoterminal` (no key, very low rate limit). |
| Solana RPC `getAccountInfo` | `encoding=jsonParsed`, `commitment=finalized`; read-only. |

OHLCV format on both sources: `[timestamp_sec, open, high, low, close, volume]`, values in USD **per requested token** (`token={mint}`). When the mint is the quote token of a pool, candles are still computed for the requested token; `requestedMintSide` records the mint's position (`base`/`quote`).

## `GET /api/examples`

Replays the curated (real) cases with fixed parameters.

| Key | Mint | Start (UTC) | Threshold |
|---|---|---|---|
| `single_spike` | `6sqbUWRHPWTDcNoyd21iL3YQLUt8o2dNprhRx1Sdpump` | `2026-12-07T08:00:00Z` | `0.0008` |
| `sol_reference` | `So11111111111111111111111111111111111111112` | `2026-12-05T13:00:00Z` | `56` |
| `pumpfrog` | `ATSgEAfycVBsUFTZ4ncryqnpphh6WckJnywc8fEKpump` | `2026-12-07T09:00:00Z` | `0.0022` |

A `200` response carries `result` (same shape as `/api/claims`) or `error: { status, code, message }`
when the analysis fails; an unknown key returns `400 VALIDATION_ERROR`. The same request limits apply.

## Limits and behaviour

- Raw upstream data (mint verification, pool list, OHLCV) is cached per `mint|start` for 5 minutes (`CLAIMS_CACHE_TTL_MS`); the threshold is not part of the key, so it is re-evaluated from the cached data without any I/O.
- Negative cache: only genuine source outages are remembered briefly (`MINT_NOT_FOUND` for 5 minutes, `UPSTREAM_UNAVAILABLE` for 30 seconds). Failures caused by local load (`BUSY` from a full queue, `TIMEOUT` from this server's own limiter) are never cached.
- At most 3 concurrent upstream calls (`UPSTREAM_MAX_CONCURRENT`) and an 8-second timeout per call (`UPSTREAM_TIMEOUT_MS`).
- Request limits: 30/minute per client (IP) and 120/minute total for the server (defaults, configurable through env).
- The endpoint has no authentication; the app is read-only and stores no wallet addresses.
