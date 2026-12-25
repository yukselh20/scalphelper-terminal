// Statistics of the trend backtest, on daily returns as fractions.

const mean = (a: number[]) => a.reduce((s, v) => s + v, 0) / a.length;

export const compound = (r: number[]): number => r.reduce((e, v) => e * (1 + v), 1) - 1;

/** Mean / sample standard deviation × √365. */
export function sharpe(r: number[]): number {
  const m = mean(r);
  return (m / Math.sqrt(r.reduce((s, v) => s + (v - m) ** 2, 0) / (r.length - 1))) * Math.sqrt(365);
}

/** Deepest fall of the equity from its peak, as a positive fraction. */
export function maxDrawdown(r: number[]): number {
  let equity = 1;
  let peak = 1;
  let worst = 0;
  for (const v of r) {
    equity *= 1 + v;
    peak = Math.max(peak, equity);
    worst = Math.max(worst, 1 - equity / peak);
  }
  return worst;
}

export const neweyWestLags = (n: number): number => Math.floor(4 * (n / 100) ** (2 / 9));

/** Bartlett-weighted long-run sum of squares of `g` (each row's influence on the estimate). */
function longRunVariance(g: number[], lags: number): number {
  let s = g.reduce((a, v) => a + v * v, 0);
  for (let l = 1; l <= lags; l++) {
    let c = 0;
    for (let t = l; t < g.length; t++) c += g[t]! * g[t - l]!;
    s += 2 * (1 - l / (lags + 1)) * c;
  }
  return s;
}

/** Newey-West t of the mean. */
export function meanT(r: number[], lags = neweyWestLags(r.length)): number {
  const m = mean(r);
  return m / Math.sqrt(longRunVariance(r.map((v) => (v - m) / r.length), lags));
}

/** Intercept of y on x (per day), slope, and the intercept's Newey-West t. */
export function neweyWestAlpha(y: number[], x: number[], lags = neweyWestLags(y.length)): { alpha: number; beta: number; t: number } {
  const mx = mean(x);
  const my = mean(y);
  const sxx = x.reduce((s, v) => s + (v - mx) ** 2, 0);
  const beta = x.reduce((s, v, i) => s + (v - mx) * (y[i]! - my), 0) / sxx;
  const alpha = my - beta * mx;
  const g = y.map((v, i) => (1 / y.length - (mx * (x[i]! - mx)) / sxx) * (v - alpha - beta * x[i]!));
  return { alpha, beta, t: alpha / Math.sqrt(longRunVariance(g, lags)) };
}

export interface VerdictInput {
  alphaT: number;
  /** Compounded net returns. */
  firstHalf: number;
  secondHalf: number;
  contributions: Map<string, number>;
}

/** The registered pass rule: alpha t ≥ 2, both halves positive, no coin above 50 % of the profit. */
export function verdict(v: VerdictInput) {
  const total = [...v.contributions.values()].reduce((a, b) => a + b, 0);
  const [coin, most] = [...v.contributions].sort((a, b) => b[1] - a[1])[0] ?? ['none', NaN];
  const top = { coin, share: most / total };
  const alphaOk = v.alphaT >= 2;
  const halvesOk = v.firstHalf > 0 && v.secondHalf > 0;
  const coinOk = total > 0 && top.share <= 0.5;
  return { alphaOk, halvesOk, coinOk, top, pass: alphaOk && halvesOk && coinOk };
}
