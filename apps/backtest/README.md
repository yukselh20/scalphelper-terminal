# Setup backtest

Replays the app's Long and Short setup alerts over Binance USD-M futures history and reports what
followed each signal. Design: `docs/superpowers/specs/2026-11-18-milestone-5-backtest-design.md`. Results: `docs/milestone-5-results.md`.

- Data comes only from `data.binance.vision` bulk files, cached in `.cache/backtest/` (gitignored).
  The one live request is `exchangeInfo` (weight 1) per `symbols` run, for the TradFi list; `--offline` skips it.
- The conditions and the firing rule are the live alert's own code (`packages/shared`), so the backtest
  and the alerts cannot disagree; `src/parity.test.ts` checks it against the live `SetupScanner`.
- Runs are written to `backtest-out/<run id>/` (gitignored): `report.md`, `signals.csv`, `signals.jsonl`, `run.json`.
  `signals.csv` holds in-sample results of every variant, and out-of-sample results only of the
  chosen grid variant and the baseline (the others stay unseen: no grid snooping).
  `signals.jsonl` is the hand-off from `run` to `report`: every variant's signals in both periods,
  with no returns. Don't count its out-of-sample rows by variant; that is the snooping the CSV avoids.

## Run it

```
npm run backtest -- all --side long      # asks before each download; --yes to skip the questions
npm run backtest -- all --side short
```

The full run of one side, with pinned dates, a log (`backtest-out/<side>-run.log`) and resume:

```
powershell -ExecutionPolicy Bypass -File scripts\backtest.ps1 -Side short              # -FromStep N resumes
```

Or stage by stage (each stage reuses the cache):

| Command | Does |
|---|---|
| `symbols` | lists the universe (delisted symbols included) |
| `download --stage base` | 15m klines and funding for every symbol, BTCUSDT 1h/4h |
| `prepare --side long` | candidate coin-days from the 15m data |
| `download --stage candidates --side long` | metrics and 1h/4h klines for those coin-days |
| `run --side long` | replays every variant (full, baseline, drop1–5, 72-variant grid), writes signals |
| `download --stage outcomes --side long` | 1m klines for the months with signals |
| `report --side long [--run <id>]` | outcomes, filters and the report |

Options: `--from 2021-09` (download start), `--to YYYY-MM` (default: newest month available),
`--signals-from 2022-01-01`, `--is-end 2025-06`, `--fee 0.05`, `--slippage 0.02` (percent per side),
`--concurrency 8`, `--offline`, `--yes`, `--relist` (ask the bucket listing again),
grid overrides `--grid-topn 5,10,20 --grid-volume strict,default,loose --grid-percentile 1,0 --grid-tf 4h,1h --grid-hidden 1,0`,
filter buckets `--buckets-oi -5,5 --buckets-taker 0.9,1.1 --buckets-dist 5,15,30`.

TradFi symbols are told apart by Binance's own `exchangeInfo` fields (`contractType` `TRADIFI_PERPETUAL`, or "TradFi" in `underlyingSubType`), with the shared `symbolKind` the live app uses too; `exchangeInfo` still lists delisted symbols (status `SETTLING`). The setup ranks count crypto only.
`HTTPS_PROXY` is honoured.

## Trend trial

`npm run trend -w @scalphelper/backtest -- check` loads the cached 15m and funding files and prints the monthly universe, with no returns.
`-- run` runs trial 2 of `docs/trials.md`. It has been run; a rerun with any rule changed is a new trial and is logged there first.
