# Milestone 5 results: the setup backtest

Date: 2026-12-25. Runs `20261124-1753-long` (commit `726c9dc`) and `20261224-2201-short`
(commit `6711eac`), same settings. The numbers come from each run's `report.md` in `backtest-out/`
(gitignored).

## Conclusion

- **Neither setup shows a proven edge at 1h or 4h.** Out-of-sample, every 1h and 4h interval of the
  Long and the Short setup includes zero.
- **The tuned variants failed out-of-sample.** Short's lost money. Long's stayed positive on
  average, but its interval includes zero and its result got worse through 2026.
- **The live alert thresholds stay unchanged.** Nothing here supports other values.
- **Shorting top gainers was not tested.** See "Not tested".

"No proven edge" is not "proven to have no edge": the out-of-sample intervals are wide (about ±1
point at 4h), so a small edge, either way, could hide in them.

## What was measured

Signals from 2022-01-01 to 2026-10-31 on 918 USDT perpetuals (crypto ranks only). In-sample ends
2025-06-30; everything after is out-of-sample. Returns are net of 0.14 % round-trip cost (fee and
slippage) and of funding. The day mean averages each day's signals first; the 95 % interval is a
day-block bootstrap of it. The baseline is the top-10 gainer (Long) or loser (Short) list plus the
volume condition alone.

## The setups against the baseline

Day mean, with the 95 % interval in brackets.

| Side | Set | Period | Signals (1h) | 1h | 4h | 24h |
|---|---|---|---:|---|---|---|
| Long | setup | in-sample | 3,289 | −0.14 % [−0.28, +0.01] | +0.05 % [−0.21, +0.31] | +0.15 % [−0.39, +0.75] |
| Long | setup | out-of-sample | 985 | +0.42 % [−0.03, +0.88] | +0.01 % [−1.11, +1.10] | +1.69 % [−0.74, +3.92] |
| Long | baseline | out-of-sample | 11,683 | −0.03 % [−0.15, +0.08] | +0.01 % [−0.21, +0.24] | +0.36 % [−0.22, +0.93] |
| Short | setup | in-sample | 6,036 | −0.14 % [−0.20, −0.07] | −0.11 % [−0.23, +0.00] | −0.08 % [−0.44, +0.27] |
| Short | setup | out-of-sample | 732 | −0.32 % [−0.88, +0.20] | −0.06 % [−0.92, +0.80] | +0.90 % [−0.91, +2.58] |
| Short | baseline | out-of-sample | 10,329 | −0.14 % [−0.25, −0.02] | −0.15 % [−0.36, +0.05] | −0.30 % [−0.85, +0.23] |

- Long at 1h comes closest out-of-sample, but it was negative in-sample, so the two periods disagree.
- Short at 1h lost in-sample by about the cost of the trade, with an interval below zero.
- The 24h means are positive out-of-sample on both sides, and those intervals include zero too. The
  Long 24h median is −2.34 %: a few large winners carry the mean.

## The tuned variants

For each side, one of 72 threshold combinations was chosen on in-sample data only, then judged once
out-of-sample.

| Side | Chosen variant | In-sample 4h | Out-of-sample 1h | Out-of-sample 4h | Out-of-sample 24h |
|---|---|---|---|---|---|
| Long | `n5-vstrict-p0-4h-h1` | +0.14 % [−0.12, +0.43] | +0.32 % [−0.21, +0.84] | +0.93 % [−0.23, +2.01] | +1.35 % [−1.08, +3.86] |
| Short | `n5-vdefault-p1-1h-h0` | +0.20 % [−0.12, +0.52] | −1.09 % [−3.35, +0.67] | −3.14 % [−6.98, +0.03] | −8.70 % [−15.93, −2.12] |

- **Long:** the 4h day mean by quarter, 2025Q3 to 2026Q4, was +4.23, +2.12, +0.53, −0.44, −0.75 and
  −0.99 %. The average rests on the first two quarters.
- **Short:** only 124 out-of-sample signals, and a clear loss at 24h.
- Neither variant was convincing even in-sample: both 4h intervals already included zero, although
  each was picked from 72.

The four filters (BTC regime, open interest change, taker ratio, distance from the daily open) did
not help either: no kept group had an out-of-sample 4h interval above zero. Some single quarters and
BTC regimes do stand clear of zero, in both directions. With this many rows, a few will by chance;
none of them is a finding.

## Decision

The live thresholds stay as they are. The alerts point at coins worth a look; these results do not
support treating an alert as a trade signal by itself.

These out-of-sample months have now been seen. Judging a new idea on them again would be tuning to
them; it needs data from after 2026-10.

## Not tested

- **Shorting top gainers.** Long bought gainers and Short sold losers, both with the move. Fading a
  gainer was never run. The Long results can't be flipped to answer it: costs are paid either way,
  the funding sign changes, and its conditions (crowd side, divergence) would differ.
- **Managed trades.** Every exit is at a fixed 1h, 4h or 24h. Stops, targets and the trader's own
  judgement on the chart are not modelled.

## Known limits

- Checks are 15 minutes apart, so an entry can be up to 15 minutes later than the live alert.
- Binance keeps flat, zero-volume bars after some delistings, and a missing funding file counts as
  zero funding. The bars affect under 0.1 % of the picks on either side; missing funding affects
  about 0.4 % of the Long signals (not counted for Short).
- The Short run has its full `report.md` but no `signals.csv`: writing it failed on a string-length
  limit, fixed since. Running step 7 (`report`) for Short again would create it; the replay and the
  downloads need not be repeated.
