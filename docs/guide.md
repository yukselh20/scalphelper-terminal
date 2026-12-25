# ScalpHelper user guide

How to run and use the app, its settings, and where its data comes from. For what the project is, see the [README](../README.md). Monitoring only: it places no trades.

A frame of movable panels. Coin tabs show one coin on four timeframes (1m / 5m / 4h / D) with Bollinger Bands, volume, open interest, RSI and Stoch RSI, with divergences marked; a reference chart (BTC, daily) sits below them; the lists panel holds the live watchlist of every Binance USDT perpetual, a Signals list filled by pasting symbols, and lists of your own. The Market Overview card shows the coin's sentiment bars, funding and fundamentals with a checklist; alerts watch the market for a long or short setup, price crosses, open interest and funding, and the coins of your tabs. Named layouts, export and import; the workspace is kept by the backend.

## Run it

Requires Node 22.13 or newer in the 22 line, or Node 24 or newer.

```
npm install
npm start
```

Open http://127.0.0.1:8787. `npm start` builds the web app and starts the backend, which serves the app and its data on that one address. The browser only talks to the backend, never to Binance.

This is the build to use day to day: coin switches are faster than on the dev server. After pulling new code, stop it and run `npm start` again.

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

### The frame

- The panels (Charts, Lists, Reference, Market Overview, News) can be dragged by their tab, stacked, and resized at their borders. Charts and Lists cannot be closed; the others can, and **+ Panel** in the top bar brings them back (up to three reference charts). News is a placeholder. **Alerts** is a panel of its own, by default stacked with Market Overview.
- The **reference chart** shows BTC on the daily timeframe by default. Click its symbol to pick another, and its timeframe and indicators work like any pane. Lists, clicks and Up / Down never change it. Its crosshair follows the coin panes by time, and the other way round.
- `⋯` next to `▦ +` saves the active tab's panes as the default for new tabs, or resets it to the built-in four.

### Lists

- **Futures** is the full watchlist. **Signals** and your own lists (`+` to create, `▾` on a list's tab to rename or delete it) hold coins in the order you added them; Up / Down step through the list you are viewing, and the coins after the active one are kept warm so stepping stays fast.
- Paste symbols into the box above a list and press **Add** (or Ctrl+Enter). Separators can be commas, spaces, semicolons or new lines, and the usual chat forms are understood: `THE`, `$THE`, `#the`, `THEUSDT`, `THE/USDT`, `THEUSDT.P`, `THE-PERP`, `PEPE` (finds `1000PEPEUSDT`). Coins already in the list are not added twice; anything not found is named under the box.
- A header click sorts a list for the moment; **Pasted order** goes back. `✕` on a row (or **Delete** with the row marked) removes a coin; **Clear** empties the list after asking. A coin Binance no longer lists stays greyed and cannot be loaded.

### Alerts

- The **Alerts** panel (or the bell in the top bar) lists the rules with their scope, a switch, edit and delete. **+ New** adds one: price cross (one coin), OI change over a window, funding level or trend (a coin, a market or a list; the trend can also require rising 1m volume, the last 15 bars against the 15 before), lean change or crowded-side flip (the coins of your open tabs). **Export** / **Import** move the rules as a file.
- **Long setup** and **Short setup** are built in (Long on, Short off). They watch the whole market for a top gainer (loser) with volume, a green (red) day, the shorts (longs) in the majority and a fresh divergence on 4h. The five conditions of each short-listed coin show under the rule. A setup fires once per event: not again by time, nor after a restart.
- Right-click on the price pane: **Alert at 0.0102** (the price under the pointer; it crosses up when set above the price, down when below). The form does the same unless you pick a direction. The alert shows as a dashed line on every pane of the coin; drag it to move the level, right-click it to remove it.
- A firing shows a toast in every window; one window plays a tone and shows a browser notification, also with the tab in the background. Sound starts after your first click in the page; notification permission is asked when you first save an alert. A notification click opens the coin.
- Alerts that fire while no window is open are counted on the bell and listed as missed; the history keeps the last 30 days (2,000 entries).

### Journal

The **Journal** panel measures whether your own trades make money. It never places an order: a real position is opened and closed at the exchange by you.

- **Log a trade:** right-click the price pane at your stop price (**Log long, stop X** below the last price, **Log short, stop X** above), or press **Log trade** in the Journal or Alerts panel, or `✚` on a fired alert. Pick at least one reason tag and a confidence of 1-3, then press Enter. The stop must be at least 0.3 % away. One open trade per coin, for real and paper each.
- The backend sets the time and entry price when you save, and records the market around it (funding, OI, long/short, volume rank, divergences, order book, BTC, your checklist). Nothing saved can be edited or deleted afterwards. A mistake can be marked **void** with a reason, only in the first 5 minutes and only if neither the stop nor the target was touched before your click; it stays visible, and its result is still measured.
- **A trade ends** at the stop, the target, after 24 hours, or when you press **Close**. Exits come from 1m candles, so a trade that ended while the app was closed is worked out on the next start. Stop and target in the same candle count as the stop, and closing by hand does not beat a stop touched earlier. A close or void is worked out when its minute is over.
- **Moving the stop:** drag the stop line of an open trade on its chart, or type a new stop in the Journal panel. Only tighter, never at or beyond the price, and not after a close, void or touch. The old stop holds until the end of that minute, the new one from the next. Every move is saved with its time and shown in the trade's details; R always uses the original stop. A real stop is moved at the exchange by you.
- **Pending:** a result is final only when every candle, BTC's candles and every funding settlement are there. Until then the trade is "pending", its details say what is missing, and Stats counts it apart. "Delisted" is used only when Binance says so.
- **Stats** keeps real and paper apart. Results are net of 0.14 % costs and funding, next to the same number minus what BTC did in that window. Under 30 trades or 15 days it only says "too few to judge"; up to 99 trades the numbers are "early, no verdict"; from 100 trades it gives a verdict from the 95 % interval. Splits by side, confidence, tag and stop moved or not are information only.
- Trades are kept in `journal.jsonl` in the data folder, with a second copy in `journal.bak.jsonl`. They are not part of the workspace export.

### Layouts, export and import

- **Layout** in the top bar switches between named layouts (up to 40), and saves the current one under a new name, renames or deletes it. A layout holds the panel arrangement, the coin tabs and the reference charts; lists and settings are shared by all layouts.
- **Export** downloads the whole workspace as `scalphelper-workspace-<date>.json`. **Import** reads such a file, checks it, and after you confirm replaces the whole workspace. A file that fails the check changes nothing and the reason is shown.
- The workspace is saved by the backend half a second after each change, and when the window is closed or hidden. It lives in `workspace.json` in the data folder (`DATA_DIR`, by default `.data/` in the project folder); the previous version is kept as `workspace.bak.json`, and a damaged file is set aside and the backup used. It is no longer kept in the browser's `localStorage`; a workspace from an early version found there is carried over once on the first start.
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
| `COINGECKO_API_KEY` | none | Optional CoinGecko Demo key for market cap and supply data, which also load without one. Can be set in a `.env` file in the project folder |
| `PORT` | `8787` | Backend port, and the address of the app under `npm start` (also set `BACKEND_URL` for the web dev server if you change it) |
| `ALLOWED_ORIGINS` | `http://127.0.0.1:5173,http://localhost:5173` | Browser origins allowed to use the backend, REST and WebSocket (comma-separated). Requests from other web pages get 403. Under `npm start` the backend's own address (`http://127.0.0.1:<PORT>`, `http://localhost:<PORT>`) is allowed as well |
| `OI_WINDOW_MIN` | `15` | Window of the "OI chg %" column |
| `SWEEP_INTERVAL_SEC` | `30` | How often open interest is refreshed for all symbols |
| `SELECTED_POLL_SEC` | `5` | How often open interest is refreshed for the open chart |
| `BINANCE_REST` | `https://fapi.binance.com` | Futures REST base |
| `BINANCE_WS` | `wss://fstream.binance.com/market` | Futures WebSocket base |
| `OI_CACHE_FILE` | `.cache/oi-history.json` | Where recent OI samples are kept between restarts |
| `DATA_DIR` | `.data` (in the project folder) | Where the workspace is saved (`workspace.json`, `workspace.bak.json`), and the alerts: rules, cooldowns, what each setup last fired for and the history counter in `alerts.json` (backup `alerts.bak.json`, used when `alerts.json` cannot be read), the alert history in `alert-history.jsonl` (newest 2,000 entries of the last 30 days) |
| `CEIL_WEIGHT_ALERTS`, `CEIL_OIHIST_ALERTS` | `85`, `60` | How far alert requests (setup short list, tab alerts) may fill Binance's request weight and OI-history limits, in percent. Alert requests wait behind the browser's own preloads. The same `CEIL_WEIGHT_<LANE>` / `CEIL_OIHIST_<LANE>` form works for the other lanes |
| `WEIGHT_LOG` | off | `1`: the backend logs one line a minute with Binance's used-weight header, the request weight per endpoint, and the weight and OI-history requests per budget lane (`alerts`, `preload`, `sweep`, …) |

## How the data works

- Price, 24h change, USD volume and funding come from two all-market Binance streams.
- Open interest has no all-market stream, so the backend asks per symbol: every symbol about every 30 seconds, the active tab's coin every 5 seconds.
- "OI chg %" compares the latest open interest with the value 15 minutes earlier. At startup the backend fetches the last 15 minutes of history per symbol so the column fills within about a minute; recent samples are also cached in `.cache/` so a restart does not have to fetch them again.
- The watchlist shows open interest in USD (so it can be sorted across coins). The chart header and OI pane show it in coins.
- The backend keeps the candles and OI history of the coins on screen, of the other open tabs and of the likely next coin in memory, kept exact by Binance's live stream, so a step to a warmed coin needs no request to Binance.
- Every Binance request goes through a budget that reads Binance's used-weight header. Background work (the sweep, pre-loading) gives way first; the active coin waits only at 95 % of the limit.
- Binance keeps about 30 days of open interest history, with 5 minutes as the finest step. On a 1m chart the past OI line moves in 5-minute steps; on D/1W/M charts it covers the last 30 days only.

## Backtest

An offline CLI replays the Long and Short setup alerts over Binance's bulk history and reports what followed each signal:

```
npm run backtest -- all --side long
```

See [`apps/backtest/README.md`](../apps/backtest/README.md) for the stages, options and outputs.

## Tests

```
npm test          # all unit tests; they never contact Binance
npm run typecheck
```

Tests read recorded Binance responses from `fixtures/`. To refresh them: `npm run check:binance -- --record`.

## Layout

```
apps/server      Backend: Binance connections, OI polling, REST + WebSocket API
apps/web         Browser app: dock frame, lists, coin tabs, reference and chart panes
apps/backtest    Offline setup backtest over Binance bulk history (CLI)
packages/shared  Types, indicators and pure logic used by both
fixtures         Recorded Binance responses for tests
scripts          Reachability check and fixture recorder
```

Charts use TradingView's `lightweight-charts` (Apache-2.0); its small logo on the chart is the required attribution.

## Third-party notices

The charts are drawn with TradingView Lightweight Charts (Apache-2.0). Its attribution notice is in [`THIRD-PARTY-NOTICES.md`](../THIRD-PARTY-NOTICES.md); the link to tradingview.com that its licence asks for is in the status bar.
