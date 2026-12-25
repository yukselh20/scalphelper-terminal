# ScalpHelper

[![CI](https://github.com/yukselh20/scalphelper-terminal/actions/workflows/ci.yml/badge.svg)](https://github.com/yukselh20/scalphelper-terminal/actions/workflows/ci.yml)

ScalpHelper is a market-monitoring terminal for Binance USDT perpetual futures that runs on your own computer: live charts, a watchlist of every coin, order book and positioning data, alerts and a trade journal in one window. It also has an offline backtester, which I used to find out whether the alerts have a trading edge (they have none that I could prove).

It only monitors. It has no exchange login and places no orders.

![The terminal: four timeframes of one coin, a BTC reference chart, the watchlist, the market overview and the alerts](docs/screenshots/terminal.png)

## What is technically interesting

### Live Binance streams

One backend holds the connections to Binance and the browser talks only to that backend. Prices, volume and funding for the whole market come from two all-market streams, and candle streams are added for the charts in use. Open interest has no all-market stream, so the backend polls it per coin: about every 30 seconds for all of them and every 5 seconds for the coin on screen. Sockets reconnect by themselves, and candles that may have missed updates are fetched again.

### Order book sync

The order book is built locally from a REST snapshot plus the diff stream, following Binance's sequence rules. Updates are buffered until the snapshot arrives, and each one must link to the one before it. If one is missing, the book is thrown away and synced again, so a book with a hole in it is never shown. See [`depthBook.ts`](apps/server/src/depthBook.ts).

### Request budget

Binance limits each IP address to 2,400 request weight a minute, and open-interest history to 1,000 requests per 5 minutes. Futures requests go through one budget with six priority lanes. The coin on screen may use up to 95 % of the weight limit, while the background open-interest sweep stops at 80 %, so background work gives way first. See [`budget.ts`](apps/server/src/budget.ts).

### Fast coin switching

Up and Down step through the watchlist. The backend loads the next coin before you get there and keeps its candles current from the live stream, so stepping to it needs no candle request to Binance. Holding the key moves only the highlight and loads one coin on release. The list order freezes for 10 seconds while you step, because a list that keeps re-sorting makes "next" unpredictable.

### Alerts engine

Rules cover price crosses, open interest, funding, positioning and two built-in setups that scan the whole market. A setup first filters every coin on data the streams already deliver, and spends requests only on the short list that is left. Each of the five conditions is shown with its value, so you can see why a coin did or did not fire. A setup fires once per event, also across a restart.

![Alert short list: five conditions for each coin, met or not met, with the values](docs/screenshots/alerts-1.png)

### Backtester without look-ahead

The backtester replays the alerts over Binance's bulk history using the same condition code as the live app. At each check it sees only what was known at that moment: closed bars, a forming bar built from closed 15-minute bars, and positioning data only once it would have been published. A [parity test](apps/backtest/src/parity.test.ts) runs the live scanner and the replay on the same synthetic market and compares their signals. Delisted coins are included, and returns are net of fees, slippage and funding.

### Trade journal

The journal records your own trades, real or paper, to measure whether they make money. The backend sets the entry time and price, and a saved trade can't be edited or deleted. Exits are worked out from 1-minute candles, and a candle that touches both stop and target counts as the stop. The stats page gives no verdict before 100 trades.

![Trade journal with open and closed paper trades](docs/screenshots/journal.png)

## Architecture

```mermaid
flowchart LR
  BWS[Binance WebSocket] --> S
  BREST[Binance REST] --> B[Request budget] --> S
  CG[CoinGecko] --> S
  S["Backend (Fastify)<br/>streams, order book, cache,<br/>alerts, journal"] <-->|REST + WebSocket| W["Browser app (React)"]
  S <--> D[(Local files)]
  H[Binance bulk history] --> T[Backtest CLI] --> R[Reports]
  P["Shared package<br/>indicators, alert conditions, journal rules"] -.-> S
  P -.-> W
  P -.-> T
```

| Part | Built with |
|---|---|
| `apps/server` | Node.js, Fastify, ws, undici |
| `apps/web` | React, Zustand, Dockview, TradingView Lightweight Charts, Vite |
| `apps/backtest` | Node.js command-line tool |
| `packages/shared` | Plain TypeScript, used by the other three |
| Tests | Vitest, Testing Library |

Everything is TypeScript in one npm workspace. There is no database: the workspace, alerts and journal are files in a local folder.

## Research result: no proven edge

I tested four ideas on Binance futures data. The signals run from January 2022 to October 2026, and the setup backtest covers 918 perpetuals. None of the four had a proven edge.

| Idea | Result |
|---|---|
| Long setup: top gainers with volume, a short-heavy crowd and a divergence | Out-of-sample 4h mean +0.01 %, 95 % interval −1.11 to +1.10 % |
| Short setup: the mirror image on top losers | Out-of-sample 4h mean −0.06 %, 95 % interval −0.92 to +0.80 % |
| Daily trend following on the 30 most traded coins | Alpha t-value 1.09 where 2 was required, and a loss in the second half |
| Shorting top gainers with a long-heavy crowd | In-sample check only: 24h day mean +0.25 % against a bar of +0.30 %, so dropped |

"No proven edge" is not proof that there is none. The out-of-sample intervals are about ±1 point at 4 hours, and a small edge could hide inside them.

How I tried to avoid fooling myself:

- The setup data was split in time. For each side, one of 72 threshold combinations was picked on data up to June 2025 and then judged once on the months after. The Short pick lost money there. The Long pick stayed positive on average, but its interval includes zero and it got worse through 2026.
- Both setups were compared with a simple baseline (top movers with volume), and the intervals resample whole days, because signals on the same day are not independent.
- The trend test's rules and pass conditions were [written down and committed](docs/trials.md) before the result, and it was run once. A long/short version looked better, but it had been declared information only, so it does not count.
- Those months have now been seen. A new idea has to be judged on data from after October 2026.

The live alert thresholds were left unchanged, and an alert means "look at this coin", not "trade it". Full numbers and known limits: [setup backtest](docs/milestone-5-results.md) and [trial log](docs/trials.md).

## Run it

You need Node.js 22.13 or newer in the 22 line, or 24 and up, and a network where Binance is reachable. No API key is needed. A CoinGecko key is optional: market cap and supply data also load without one, and if you have a key, put `COINGECKO_API_KEY=...` in a `.env` file in the project folder.

```
npm install
npm start
```

Then open http://127.0.0.1:8787. The [user guide](docs/guide.md) covers the panels, alerts, journal, settings and what to do if Binance is blocked. The backtester has [its own README](apps/backtest/README.md).

## Test it

```
npm test
npm run typecheck
```

The suite has 1,974 tests. They run on recorded and synthetic data and never contact Binance.

## Built with Claude Code

I set the goals and the rules, reviewed the designs and tested the app. The AI wrote most of the code, and nearly every commit carries a co-author line that says so.

## Disclaimer

This is a monitoring and research tool, not financial advice. Trading futures can lose you money quickly, and nothing here has been shown to make any.

## License

[MIT](LICENSE). The charts use TradingView Lightweight Charts (Apache-2.0); see [third-party notices](THIRD-PARTY-NOTICES.md).
