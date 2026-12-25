<h1 align="center">ScalpHelper</h1>

<p align="center">A local market-monitoring terminal for Binance USDT perpetuals, with alerts, a trade journal and a backtester.</p>

<p align="center">
  <a href="https://github.com/yukselh20/scalphelper-terminal/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/yukselh20/scalphelper-terminal/actions/workflows/ci.yml/badge.svg"></a>
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-blue"></a>
  <img alt="TypeScript 7" src="https://img.shields.io/badge/TypeScript-7-3178C6?logo=typescript&logoColor=white">
  <img alt="React 19" src="https://img.shields.io/badge/React-19-20232A?logo=react">
  <img alt="Node 22.13 or newer" src="https://img.shields.io/badge/Node-22.13%2B-5FA04E?logo=nodedotjs&logoColor=white">
</p>

<img width="100%" alt="The terminal: four timeframes of one coin, a BTC reference chart, the watchlist, the market overview and the alerts" src="docs/screenshots/terminal.png">

It only monitors: there is no exchange login, and it places no orders.

## ✨ Features

| Feature | What it does |
|---|---|
| **Charts** | Up to 16 per tab, nine timeframes, eight indicators |
| **Divergences** | Marks RSI and Stoch RSI divergences on the chart |
| **Watchlist** | Live price, volume, funding and open interest for every coin |
| **Market overview** | Order book balance, long/short ratios, funding and market cap |
| **Checklist** | Checks your own entry conditions live for the open coin |
| **Alerts** | Seven rule types, from price crosses to whole-market setups |
| **Trade journal** | Measures your real and paper trades after costs |
| **Backtester** | Replays the alert setups over years of Binance history |

| Alerts | Trade journal |
|:---:|:---:|
| <img alt="Alert short list: five conditions for each coin, met or not met, with the values" src="docs/screenshots/alerts-1.png"> | <img alt="Trade journal with open and closed paper trades" src="docs/screenshots/journal.png"> |
| Every condition shows its value | Paper trades with stops and results in R |

## ⚙️ Engineering highlights

| Problem | Solution | Code |
|---|---|---|
| **Live streams** drop or go silent | Reconnect automatically, then refetch candles that may have gaps | [socket](apps/server/src/reconnectingSocket.ts) |
| **Order book** breaks if one update is lost | Check every update's sequence; on a gap, discard and resync | [book](apps/server/src/depthBook.ts) |
| **Request limit** of 2,400 weight a minute | Six priority lanes; background work gives way first | [budget](apps/server/src/budget.ts) |
| **Coin switching** has to load several charts | Preload the next coin: 86 ms median, 105 ms p95, measured on one PC | [cache](apps/server/src/candleCache.ts) |
| **Restarts** could repeat an alert | Save what each setup fired for, so an event fires once | [store](apps/server/src/alertStore.ts) |
| **Backtests** can peek at the future | Each check sees only data known at that moment | [history](apps/backtest/src/history.ts), [parity test](apps/backtest/src/parity.test.ts) |
| **Journals** can be edited to look better | The log is append-only; the app can't change or delete a trade | [journal](apps/server/src/journalStore.ts) |

More detail on each row: [How it works](docs/how-it-works.md).

## 🧩 Architecture

```mermaid
flowchart TB
  BWS[Binance streams] --> S
  BREST[Binance REST] --> B[Request budget] --> S
  CG[CoinGecko] --> S
  S["Backend<br/>order book, cache, alerts, journal"] <--> W["Browser app"]
  S <--> D[(Local files)]
  H[Binance bulk history] --> T[Backtester] --> R[Reports]
  P["Shared package<br/>indicators and alert conditions"] -.-> S
  P -.-> T
```

| Part | Built with |
|---|---|
| Backend | Node.js, Fastify, ws, undici |
| Browser app | React, Zustand, Dockview, Lightweight Charts, Vite |
| Backtester | Node.js command-line tool |
| Shared package | Plain TypeScript, used by all three |
| Tests | Vitest, Testing Library |

## 🔬 Research result: no proven edge

I tested four ideas on signals from January 2022 to October 2026.

| Idea | Result |
|---|---|
| Long setup: buy top gainers | Out-of-sample 4h mean +0.01 %, 95 % interval −1.11 to +1.10 % |
| Short setup: sell top losers | Out-of-sample 4h mean −0.06 %, 95 % interval −0.92 to +0.80 % |
| Daily trend following, 30 most traded coins | Alpha t-value 1.09 where 2 was required |
| Short top gainers with a long-heavy crowd | In-sample 24h mean +0.25 % against a bar of +0.30 %, dropped |

So an alert means "look at this coin", not "trade it".

<details>
<summary><b>How I avoided fooling myself</b></summary>

- **Split in time.** One of 72 threshold combinations per side was picked on data up to June 2025, then judged once on later months.
- **The picks failed.** Short's lost money out-of-sample; Long's interval includes zero, and it got worse through 2026.
- **Baseline.** Both setups were compared with simply taking the top movers with volume.
- **Honest intervals.** They resample whole days, because signals on the same day are not independent.
- **Rules first.** The trend test's rules and pass conditions were [committed before the result](docs/trials.md), and it ran once.
- **Used data stays used.** A new idea has to be judged on data from after October 2026.
- **Limits.** "No proven edge" is not proof of none: a small edge could hide inside intervals this wide.

Full numbers: [setup backtest](docs/milestone-5-results.md) and [trial log](docs/trials.md).

</details>

## ⚖️ How it compares to TradingView

TradingView is far bigger, and this is not a replacement for it. ScalpHelper is one focused screen for Binance perpetuals.

| | ScalpHelper | TradingView |
|---|---|---|
| Price | Free and open source | Free plan plus paid plans |
| Charts per tab | Up to 16 | 1 on the free plan |
| Indicators per chart | Up to 20 | 2 on the free plan |
| Indicators available | 8 | 400+ built in, 150K+ from the community |
| Markets | Binance USDT perpetuals | Many markets worldwide |
| Drawing tools, scripting, mobile app | No | Yes |

<sub>TradingView figures from [its pricing page](https://www.tradingview.com/pricing/), December 2026.</sub>

## 🚀 Run and test

```bash
npm install         # Node 22.13+ (22 line) or 24+
npm start           # then open http://127.0.0.1:8787

npm test            # never contacts Binance
npm run typecheck
```

Usage, settings and the optional CoinGecko key (`COINGECKO_API_KEY`): [user guide](docs/guide.md).

## 🤖 Built with Claude Code

I set the goals and rules, reviewed the designs and tested the app. The AI wrote most of the code.

## 🙏 Credits

Layout and feature set inspired by Visivero, a commercial crypto terminal; ScalpHelper is an independent project, not affiliated with it, and uses none of its code or assets.

Charts by [TradingView Lightweight Charts](https://github.com/tradingview/lightweight-charts) (Apache-2.0, see [notices](THIRD-PARTY-NOTICES.md)).

## 📄 Disclaimer and license

Not financial advice: futures trading can lose you money quickly, and nothing here has been shown to make any. Released under the [MIT License](LICENSE).
