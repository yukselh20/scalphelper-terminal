# How it works

The longer version of the engineering table in the [README](../README.md).

## Live Binance streams

One backend holds the connections to Binance and the browser talks only to that backend. Prices, volume and funding for the whole market come from two all-market streams, and candle streams are added for the charts in use.

Open interest has no all-market stream, so the backend polls it per coin: about every 30 seconds for all of them and every 5 seconds for the coin on screen.

Sockets reconnect by themselves, also when a connection stays open but goes silent for 60 seconds. Candles that may have missed updates are fetched again. Code: [`reconnectingSocket.ts`](../apps/server/src/reconnectingSocket.ts), [`binanceStream.ts`](../apps/server/src/binanceStream.ts).

## Order book sync

The order book is built locally from a REST snapshot plus the diff stream, following Binance's sequence rules. Updates are buffered until the snapshot arrives, and each one must link to the one before it. If one is missing, the book is thrown away and synced again, so a book with a hole in it is never shown. Code: [`depthBook.ts`](../apps/server/src/depthBook.ts), [`depthFeed.ts`](../apps/server/src/depthFeed.ts).

## Request budget

Binance limits each IP address to 2,400 request weight a minute, and open-interest history to 1,000 requests per 5 minutes. Futures requests go through one budget with six priority lanes. The coin on screen may use up to 95 % of the weight limit, while the background open-interest sweep stops at 80 %, so background work gives way first. Code: [`budget.ts`](../apps/server/src/budget.ts).

## Fast coin switching

Up and Down step through the watchlist. The backend loads the next coin before you get there and keeps its candles current from the live stream, so stepping to it needs no candle request to Binance. Holding the key moves only the highlight and loads one coin on release. The list order freezes for 10 seconds while you step, because a list that keeps re-sorting makes "next" unpredictable.

Measured times from the key press until every pane has painted the new coin's candles and indicators:

| Case | Median | 95th percentile |
|---|---:|---:|
| Preloaded coin | 86 ms | 105 ms |
| Coin in another open tab | 80 ms | 100 ms |
| Coin that has to be fetched from Binance | 429 ms | 744 ms |

These are from one PC on 2026-11-16, in everyday Chrome with the production build and the default layout. Your numbers will differ; add `?perf=1` to the address to see them in the status bar. Code: [`candleCache.ts`](../apps/server/src/candleCache.ts), [`stepping.ts`](../apps/web/src/lib/stepping.ts), [`switchTiming.ts`](../apps/web/src/lib/switchTiming.ts).

## Alerts engine

Rules cover price crosses, open interest, funding, positioning and two built-in setups that scan the whole market. A setup first filters every coin on data the streams already deliver, and spends requests only on the short list that is left. Each of the five conditions is shown with its value, so you can see why a coin did or did not fire.

A setup fires once per event. What it last fired for is saved to disk, so a restart does not repeat it. Code: [`alertEngine.ts`](../apps/server/src/alertEngine.ts), [`setupScanner.ts`](../apps/server/src/setupScanner.ts), [`alertStore.ts`](../apps/server/src/alertStore.ts).

## Backtester without look-ahead

The backtester replays the alerts over Binance's bulk history using the same condition code as the live app. At each check it sees only what was known at that moment: closed bars, a forming bar built from closed 15-minute bars, and positioning data only once it would have been published.

A [parity test](../apps/backtest/src/parity.test.ts) runs the live scanner and the replay on the same synthetic market and compares their signals. Delisted coins are included, and returns are net of fees, slippage and funding. Code: [`history.ts`](../apps/backtest/src/history.ts), [`replay.ts`](../apps/backtest/src/replay.ts). Commands: [backtest README](../apps/backtest/README.md).

## Trade journal

The journal records your own trades, real or paper, to measure whether they make money. The backend sets the entry time and price, and the app can't edit or delete a saved trade: every later step, such as a moved stop, is a new line in an append-only file.

Exits are worked out from 1-minute candles, and a candle that touches both stop and target counts as the stop. The stats page gives no verdict before 100 trades. Code: [`journalStore.ts`](../apps/server/src/journalStore.ts), [`journalTracker.ts`](../apps/server/src/journalTracker.ts).
