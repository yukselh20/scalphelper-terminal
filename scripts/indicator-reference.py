"""Independent reference values for the built-in indicators.

Written separately from the TypeScript definitions, in the plainest way possible (no shared helpers,
no incremental tricks), so that the two only agree if both are right. Standard library only.

    python scripts/indicator-reference.py

Reads fixtures/klines.BTCUSDT.1h.1000.json and writes fixtures/indicators.BTCUSDT.1h.json with the
last 50 values of every plot, using each indicator's default parameters.
"""
import json
import math
import os

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'fixtures')
rows = json.load(open(os.path.join(ROOT, 'klines.BTCUSDT.1h.1000.json')))
o = [float(r[1]) for r in rows]
h = [float(r[2]) for r in rows]
l = [float(r[3]) for r in rows]
c = [float(r[4]) for r in rows]
v = [float(r[5]) for r in rows]
n = len(c)


def mean(xs):
    return sum(xs) / len(xs)


def window_mean(xs, length):
    out = [None] * len(xs)
    for i in range(len(xs)):
        w = xs[i - length + 1:i + 1] if i >= length - 1 else []
        if len(w) == length and all(x is not None for x in w):
            out[i] = mean(w)
    return out


# EMA 50, seeded with the simple average of the first 50 closes.
ema = [None] * n
ema[49] = mean(c[:50])
for i in range(50, n):
    ema[i] = c[i] * (2 / 51) + ema[i - 1] * (1 - 2 / 51)

# Bollinger Bands 20, 2: population standard deviation.
basis, upper, lower = [None] * n, [None] * n, [None] * n
for i in range(19, n):
    w = c[i - 19:i + 1]
    m = mean(w)
    sd = math.sqrt(sum((x - m) ** 2 for x in w) / 20)
    basis[i], upper[i], lower[i] = m, m + 2 * sd, m - 2 * sd

# RSI 14, Wilder.
gains = [max(c[i] - c[i - 1], 0) for i in range(1, n)]
losses = [max(c[i - 1] - c[i], 0) for i in range(1, n)]
rsi = [None] * n
avg_gain, avg_loss = mean(gains[:14]), mean(losses[:14])
for i in range(14, n):
    if i > 14:
        avg_gain = (avg_gain * 13 + gains[i - 1]) / 14
        avg_loss = (avg_loss * 13 + losses[i - 1]) / 14
    if avg_loss == 0:
        rsi[i] = 50.0 if avg_gain == 0 else 100.0
    else:
        rsi[i] = 100 - 100 / (1 + avg_gain / avg_loss)

# Stochastic RSI 14, 14, 3, 3.
stoch = [None] * n
for i in range(n):
    w = rsi[i - 13:i + 1] if i >= 13 else []
    if len(w) == 14 and all(x is not None for x in w):
        lo, hi = min(w), max(w)
        stoch[i] = 0.0 if hi == lo else (rsi[i] - lo) / (hi - lo) * 100
k = window_mean(stoch, 3)
d = window_mean(k, 3)

# Linear regression channel over the last 100 closes, 2 standard deviations of the residuals.
xs = list(range(100))
ys = c[-100:]
mx, my = mean(xs), mean(ys)
slope = sum((x - mx) * (y - my) for x, y in zip(xs, ys)) / sum((x - mx) ** 2 for x in xs)
intercept = my - slope * mx
line = [intercept + slope * x for x in xs]
resid_sd = math.sqrt(sum((y - f) ** 2 for y, f in zip(ys, line)) / 100)
mid = [None] * (n - 100) + line
lr_upper = [None] * (n - 100) + [f + 2 * resid_sd for f in line]
lr_lower = [None] * (n - 100) + [f - 2 * resid_sd for f in line]

# Accumulation / Distribution.
ad, total = [], 0.0
for i in range(n):
    if h[i] != l[i]:
        total += ((c[i] - l[i]) - (h[i] - c[i])) / (h[i] - l[i]) * v[i]
    ad.append(total)

out = {
    'bars': n,
    'lastBarTime': rows[-1][0] // 1000,
    'plots': {
        'ema.ema': ema, 'bb.basis': basis, 'bb.upper': upper, 'bb.lower': lower,
        'rsi.rsi': rsi, 'stochrsi.k': k, 'stochrsi.d': d,
        'linreg.mid': mid, 'linreg.upper': lr_upper, 'linreg.lower': lr_lower,
        'accdist.ad': ad, 'volume.volume': v,
    },
}
out['plots'] = {key: values[-50:] for key, values in out['plots'].items()}
with open(os.path.join(ROOT, 'indicators.BTCUSDT.1h.json'), 'w', newline='\n') as f:
    json.dump(out, f, indent=1)
    f.write('\n')
print('wrote fixtures/indicators.BTCUSDT.1h.json for', n, 'bars')
