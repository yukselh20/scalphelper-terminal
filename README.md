# ScalpHelper

A local crypto market-monitoring terminal for scalping. Monitoring only: it places no trades.

Milestone 1: a live watchlist of every Binance USDT perpetual and one live chart with EMA 50, volume and an open interest pane. See `BRIEF.md` for the full goal and `docs/superpowers/specs/` for the design.

![Milestone 1](docs/milestone-1.jpg)

## Run it

Requires Node 20 or newer.

```
npm install
npm run dev
```

Open http://127.0.0.1:5173. The backend listens on http://127.0.0.1:8787; the browser only talks to the backend, never to Binance.

## If Binance is not reachable

Check first:

```
npm run check:binance
```

It tests each REST endpoint and the WebSocket streams the app uses and prints `OK` or `FAIL` per line. If they fail, set an HTTPS proxy before starting (PowerShell):

```
$env:HTTPS_PROXY = "http://127.0.0.1:1080"
npm run check:binance
npm run dev
```

Both REST calls and WebSocket connections go through the proxy.

## Settings (environment variables)

| Variable | Default | Meaning |
|---|---|---|
| `HTTPS_PROXY` | none | Proxy for all Binance traffic |
| `PORT` | `8787` | Backend port (also set `BACKEND_URL` for the web dev server if you change it) |
| `ALLOWED_ORIGINS` | `http://127.0.0.1:5173,http://localhost:5173` | Browser origins allowed to open the backend WebSocket (comma-separated) |
| `OI_WINDOW_MIN` | `15` | Window of the "OI chg %" column |
| `SWEEP_INTERVAL_SEC` | `30` | How often open interest is refreshed for all symbols |
| `SELECTED_POLL_SEC` | `5` | How often open interest is refreshed for the open chart |
| `BINANCE_REST` | `https://fapi.binance.com` | Futures REST base |
| `BINANCE_WS` | `wss://fstream.binance.com/market` | Futures WebSocket base |
| `OI_CACHE_FILE` | `.cache/oi-history.json` | Where recent OI samples are kept between restarts |

## How the data works

- Price, 24h change, USD volume and funding come from two all-market Binance streams.
- Open interest has no all-market stream, so the backend asks per symbol: every symbol about every 30 seconds, the open chart every 5 seconds.
- "OI chg %" compares the latest open interest with the value 15 minutes earlier. At startup the backend fetches the last 15 minutes of history per symbol so the column fills within about a minute; recent samples are also cached in `.cache/` so a restart does not have to fetch them again.
- The watchlist shows open interest in USD (so it can be sorted across coins). The chart header and OI pane show it in coins.
- Binance keeps about 30 days of open interest history, with 5 minutes as the finest step. On a 1m chart the past OI line moves in 5-minute steps; on D/1W/M charts it covers the last 30 days only.

## Tests

```
npm test          # all unit tests; they never contact Binance
npm run typecheck
```

Tests read recorded Binance responses from `fixtures/`. To refresh them: `npm run check:binance -- --record`.

## Layout

```
apps/server      Backend: Binance connections, OI polling, REST + WebSocket API
apps/web         Browser app: watchlist and chart
packages/shared  Types and pure logic used by both
fixtures         Recorded Binance responses for tests
scripts          Reachability check and fixture recorder
```

Charts use TradingView's `lightweight-charts` (Apache-2.0); its small logo on the chart is the required attribution.
