# ScalpHelper

A local crypto market-monitoring terminal for scalping. Monitoring only: it places no trades.

Milestone 2a: a live watchlist of every Binance USDT perpetual and coin tabs, each showing one coin on four timeframes (1m / 5m / 4h / D) with Bollinger Bands, volume, open interest, RSI and Stoch RSI. See `BRIEF.md` for the full goal, `docs/superpowers/specs/` for the design and `docs/milestone-2a-review-notes.md` for the measured switch times.

![Milestone 2a](docs/milestone-2a.jpg)

## Run it

Requires Node 20 or newer.

```
npm install
npm start
```

Open http://127.0.0.1:8787. `npm start` builds the web app and starts the backend, which serves the app and its data on that one address. The browser only talks to the backend, never to Binance.

This is the build to use day to day: coin switches are about 60 ms faster than on the dev server (see `docs/milestone-2a-review-notes.md`). After pulling new code, stop it and run `npm start` again.

### While changing the code

```
npm run dev
```

Open http://127.0.0.1:5173. This runs the backend on 8787 and the Vite dev server on 5173, with reload on every change.

## Using it

- **Up / Down** step to the previous / next coin of the watchlist and load it into the active tab. They work wherever you last clicked (a chart, a tab), except while typing in a field or with a dialog or menu open. Holding the key moves only the highlight; the coin loads when you let go.
- **Click** a row to load that coin into the active tab. **Ctrl+click** or **middle-click** opens it in a new tab in the background.
- **Crypto / TradFi / All** above the list filters it; stepping follows the filtered list. While you step, the list order is frozen for 10 seconds so "next" stays where it was.
- Each pane has a timeframe menu and an **Indicators** menu. Hover an indicator in the legend to hide it, open its settings, move it or remove it. `▦ +` adds a pane, `+` a tab.
- A coin change keeps the charts and resets them: the new coin's decimals, auto-scale on every pane, the latest 100 bars.
- Tabs, panes and indicators are remembered in this browser (`localStorage`).
- Add `?perf=1` to the address to see switch times (last / median / 95th percentile) in the status bar. The status bar also shows how much of Binance's request weight is in use, and turns amber when the background open-interest sweep has had to slow down.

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
| `PORT` | `8787` | Backend port, and the address of the app under `npm start` (also set `BACKEND_URL` for the web dev server if you change it) |
| `ALLOWED_ORIGINS` | `http://127.0.0.1:5173,http://localhost:5173` | Browser origins allowed to use the backend, REST and WebSocket (comma-separated). Requests from other web pages get 403. Under `npm start` the backend's own address (`http://127.0.0.1:<PORT>`, `http://localhost:<PORT>`) is allowed as well |
| `OI_WINDOW_MIN` | `15` | Window of the "OI chg %" column |
| `SWEEP_INTERVAL_SEC` | `30` | How often open interest is refreshed for all symbols |
| `SELECTED_POLL_SEC` | `5` | How often open interest is refreshed for the open chart |
| `BINANCE_REST` | `https://fapi.binance.com` | Futures REST base |
| `BINANCE_WS` | `wss://fstream.binance.com/market` | Futures WebSocket base |
| `OI_CACHE_FILE` | `.cache/oi-history.json` | Where recent OI samples are kept between restarts |

## How the data works

- Price, 24h change, USD volume and funding come from two all-market Binance streams.
- Open interest has no all-market stream, so the backend asks per symbol: every symbol about every 30 seconds, the active tab's coin every 5 seconds.
- "OI chg %" compares the latest open interest with the value 15 minutes earlier. At startup the backend fetches the last 15 minutes of history per symbol so the column fills within about a minute; recent samples are also cached in `.cache/` so a restart does not have to fetch them again.
- The watchlist shows open interest in USD (so it can be sorted across coins). The chart header and OI pane show it in coins.
- The backend keeps the candles and OI history of the coins on screen, of the other open tabs and of the likely next coin in memory, kept exact by Binance's live stream, so a step to a warmed coin needs no request to Binance.
- Every Binance request goes through a budget that reads Binance's used-weight header. Background work (the sweep, pre-loading) gives way first; the active coin waits only at 95 % of the limit.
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
apps/web         Browser app: watchlist, coin tabs and chart panes
packages/shared  Types, indicators and pure logic used by both
fixtures         Recorded Binance responses for tests
scripts          Reachability check and fixture recorder
```

Charts use TradingView's `lightweight-charts` (Apache-2.0); its small logo on the chart is the required attribution.

## Third-party notices

The charts are drawn with TradingView Lightweight Charts (Apache-2.0). Its attribution notice is in [`THIRD-PARTY-NOTICES.md`](THIRD-PARTY-NOTICES.md); the link to tradingview.com that its licence asks for is in the status bar.
