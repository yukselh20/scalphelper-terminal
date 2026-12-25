# Trial log

Every strategy test on the 2021-09 to 2026-10 data, one entry per trial. A spec is committed before
its result and run once. A rerun with any rule changed is a new trial with its own entry.

| # | Date | Trial | Status |
|---|---|---|---|
| 1 | 2026-12-25 | Idea 3 check: short top gainers with long share > 50 %, 24h, in-sample | Dropped: day mean +0.25 %, bar +0.30 % |
| 2 | 2026-12-25 | Daily time-series trend, top 30 perps (`trend-test`) | Not proven, idea closed: alpha t 1.09, second half −1.12 % |

## Trial 1: idea 3 check

Short the top gainers whose long account share is above 50 %, hold 24h, in-sample only. The day mean
was +0.25 % against a bar of +0.30 %, so the idea is dropped.

## Trial 2: daily time-series trend

### Spec, as given

No tuning, no grid, run once.

- **Universe:** on the 1st of each month, the top 30 USDT perps by trailing 30-day quote volume with
  120+ days of history. Include delisted coins. Exclude TradFi, index contracts and stablecoins.
- **Signal:** daily at 00:00 UTC, long if close > close 28 days ago, else flat. Trade at the 00:15 open.
- **Weight per coin:** 10 % / annualised 30-day volatility / 30. Gross max 1x. Resize only when the
  target moves more than 25 %.
- **Costs:** 0.07 % per side plus actual funding.
- **Period:** 2022-01-01 to 2026-10-31.
- **Benchmark:** same coins, weights and costs, always long.
- **Pass** only if alpha vs the benchmark has Newey-West t >= 2, net return is positive in both
  halves (split 2024-05-31), and no coin makes more than 50 % of the profit. Otherwise: "not proven".
- **Secondary, information only:** long/short version.
- Data: only the cached 15m klines and funding files, no downloads.

### Readings fixed before the run

The spec leaves these open. They were settled after looking at the raw files (gaps, frozen bars,
contract dates) and before computing any strategy return.

Signal and sizing

- The 00:00 close is the close of the last 15m bar closed by 00:00. The 28-day-old close is the same
  thing 28 days earlier.
- Volatility: sample standard deviation of the last 30 daily close-to-close returns × √365.
- "Target moves more than 25 %": the target weight differs from the weight now held by more than
  25 % of the weight now held (as in the source document of idea 1). Entries, and exits on a flat
  signal or on leaving the universe, always trade.
- Weights are fractions of the portfolio's own equity at the 00:15 prices. If the targets add up to
  more than 1, all are scaled down to 1.
- The long/short version is short when close < close 28 days ago, flat when equal.

Universe

- Quote volume: the bars opened in the 30 days before 00:00 on the 1st. History: the contract's first
  bar is at least 120 days older than that. The cache starts at 2021-09-01, so for older coins
  history is counted from there (122 days on 2022-01-01).
- TradFi by Binance's own contract type, as in the rest of the app. A TradFi ticker's bars from before
  the current contract's onboard date belong to an older crypto coin and count as crypto (ANT, MDT, NU).
- Index contracts: `underlyingType` INDEX (ALL, BTCDOM, DEFI) plus BLUEBIRD and FOOTBALL, which
  exchangeInfo no longer lists. Stablecoins: USDC. PAXG and XAUT stay in: Binance lists them as crypto.

Delisting and gaps

- A coin is dead from the first bar of a zero-volume run of 24 h or more, or after its last traded bar
  if the files end before the data does. An open position closes at the last traded price and pays the
  normal cost.
- A ticker that trades again after a dead stretch, or whose current contract's onboard date is over 3
  days after its first bar, starts a new history (LIT, PUMP, BNX's 1:100 split and others). No
  return, volume or 120-day count crosses that point.
- The archive has holes in live coins (about 45 coins on 2022-02-26 to 28 and 2022-04-01 to 02). The
  position is held through them at the last price and trades wait for the next 00:15 bar.

Funding

- Each settlement is charged on the position's value at that time (open of the bar at the settlement):
  longs pay a positive rate, shorts receive it. The 00:00 settlement falls on the position held
  before the 00:15 trade.
- A missing funding file counts as zero; held coin-days without one are counted in the report.

Statistics

- One return per day, from 00:15 to the next 00:15, net of costs and funding. The first is 2022-01-01.
  The last, 2026-10-31, ends at 24:00, when everything is closed at cost.
- Sharpe: mean / standard deviation of daily returns × √365, no risk-free rate. Max drawdown on daily
  equity.
- Alpha: the intercept of daily strategy returns regressed on daily benchmark returns, shown × 365.
  Newey-West t with Bartlett weights and 7 lags, floor(4 × (n / 100)^(2/9)).
- Halves: 2022-01-01 to 2024-05-31 and 2024-06-01 to 2026-10-31, each compounded.
- Coin share of the profit: the coin's daily contributions (its P&L / that day's starting equity)
  summed, over the same sum for all coins. If the total is not positive, this condition fails.

### Result

Run once on 2026-12-25 at commit `b9edfe2` (spec registered in `0a48444`), output in
`backtest-out/20261225-0724-trend/` (gitignored). **Not proven.**

| Condition | Result | |
|---|---|---|
| Alpha t >= 2 | 1.09 | not met |
| Net return positive in both halves | +6.60 % and −1.12 % | not met |
| No coin above 50 % of the profit | DOGE, 22.0 % | met |

| Version | Net return | Per year | Sharpe | Max drawdown | Alpha per year | Alpha t | Beta |
|---|---:|---:|---:|---:|---:|---:|---:|
| Strategy (long/flat) | +5.40 % | +1.09 % | 0.29 | −5.59 % | +1.35 % | 1.09 | 0.38 |
| Benchmark (always long) | −3.75 % | −0.79 % | −0.06 | −12.44 % | – | – | 1 |
| Long/short, information only | +13.77 % | +2.70 % | 0.49 | −6.29 % | +2.72 % | 1.10 | −0.24 |

- The weight rule keeps the book small: the strategy's mean gross exposure is 5 % of equity, the
  benchmark's 12 %. Returns and drawdowns are on that scale; Sharpe and t do not depend on it.
- Costs took 1.36 points and funding 0.95 points over the period (sums of daily fractions).
- 40 of 22,716 held coin-days had no funding file and count as zero.
- The long/short version was declared information only. Its t is no better, and picking it now would
  be choosing after seeing the result.
- Check: a separate Python implementation reading the raw files gave the same daily returns for all
  three versions. It took the coins that were ever in the universe from this run, so it does not
  check the volume ranking against the coins that never were.
