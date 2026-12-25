import { DAY_MS } from './keys';
import type { DayAxis, DaySegment } from './trendData';

// The daily trend portfolio, exactly as registered in docs/trials.md (trial 2). Nothing here is an
// option to tune: `mode` picks the strategy, its benchmark or the long/short version.

const BAR_MS = 900_000;
const LOOKBACK = 28;
const VOL_DAYS = 30;
const VOLUME_DAYS = 30;
const MIN_HISTORY_DAYS = 120;
const COIN_VOL = 0.1;
const SLOTS = 30;
const RESIZE = 0.25;

/** `long`: long or flat. `always`: the benchmark. `longShort`: long or short. */
export type Mode = 'long' | 'always' | 'longShort';

export interface SimConfig {
  axis: DayAxis;
  /** First and last trading day (axis index), both included. */
  fromDay: number;
  toDay: number;
  /** Cost per side as a fraction of the traded value. */
  costRate: number;
  mode: Mode;
  topN: number;
}

export interface SimDay {
  day: number;
  /** Net return from this day's 00:15 to the next one's. */
  ret: number;
  /** |position| / equity after the trades. */
  gross: number;
  /** Traded value / equity. */
  turnover: number;
  held: string[];
}

export interface SimResult {
  days: SimDay[];
  /** Per coin: the sum of its daily P&L / that day's starting equity. */
  contributions: Map<string, number>;
  /** Sums of daily cost and funding paid, as fractions of the day's equity. */
  costs: number;
  funding: number;
  trades: number;
  coinDays: number;
  fundingMissingDays: number;
}

/** The month's universe at midnight `day`: trading, 120+ days old, highest quote volume of the 30 days before. */
export function selectUniverse(segments: DaySegment[], day: number, axisStartMs: number, topN: number): DaySegment[] {
  const t = axisStartMs + day * DAY_MS;
  const volume = (s: DaySegment) => {
    let v = 0;
    for (let d = day - VOLUME_DAYS; d < day; d++) v += s.qv[d]!;
    return v;
  };
  return segments
    .filter((s) => s.startMs <= t - MIN_HISTORY_DAYS * DAY_MS && s.endMs > t)
    .map((s) => ({ s, v: volume(s) }))
    .sort((a, b) => b.v - a.v || (a.s.binance < b.s.binance ? -1 : 1))
    .slice(0, topN)
    .map(({ s }) => s);
}

/** Target weights at midnight `day`, from closes known then. */
export function targetWeights(universe: DaySegment[], day: number, mode: Mode): number[] {
  const weights = universe.map(({ close }) => {
    const move = Math.sign(close[day]! - close[day - LOOKBACK]!);
    const side = mode === 'always' ? 1 : mode === 'long' ? Math.max(0, move) : move;
    if (side === 0) return 0;
    const returns: number[] = [];
    for (let d = day - VOL_DAYS + 1; d <= day; d++) returns.push(close[d]! / close[d - 1]! - 1);
    const m = returns.reduce((a, b) => a + b, 0) / VOL_DAYS;
    const sd = Math.sqrt(returns.reduce((a, b) => a + (b - m) ** 2, 0) / (VOL_DAYS - 1));
    const w = (side * COIN_VOL) / (sd * Math.sqrt(365)) / SLOTS;
    if (!Number.isFinite(w)) throw new Error(`no usable volatility on day ${day}`);
    return w;
  });
  const gross = weights.reduce((a, w) => a + Math.abs(w), 0);
  return gross > 1 ? weights.map((w) => w / gross) : weights;
}

export function simulate(segments: DaySegment[], cfg: SimConfig): SimResult {
  const { axis } = cfg;
  const dayMs = (d: number) => axis.startMs + d * DAY_MS;
  /** Price at the day's 00:15, or the last one known when there is no bar (hole, delisted, end of data). */
  const markOf = (s: DaySegment, d: number) => (Number.isFinite(s.px[d]!) ? s.px[d]! : s.close[d]!);
  const units = new Map<DaySegment, number>();
  const out: SimResult = { days: [], contributions: new Map(), costs: 0, funding: 0, trades: 0, coinDays: 0, fundingMissingDays: 0 };
  let equity = 1;
  let universe: DaySegment[] = [];

  for (let d = cfg.fromDay; d <= cfg.toDay; d++) {
    if (d === cfg.fromDay || new Date(dayMs(d)).getUTCDate() === 1) universe = selectUniverse(segments, d, axis.startMs, cfg.topN);
    const weights = targetWeights(universe, d, cfg.mode);
    const target = new Map(universe.map((s, i) => [s, weights[i]!]));
    const start = equity;
    let pnl = 0;
    let turnover = 0;
    const book = (s: DaySegment, amount: number) => {
      pnl += amount;
      out.contributions.set(s.binance, (out.contributions.get(s.binance) ?? 0) + amount / start);
    };
    const pay = (s: DaySegment, value: number) => {
      turnover += value / start;
      out.costs += (cfg.costRate * value) / start;
      out.trades++;
      book(s, -cfg.costRate * value);
    };

    for (const s of new Set([...units.keys(), ...universe])) {
      const dead = s.endMs <= dayMs(d) + BAR_MS;
      // No 00:15 bar in a live coin: a hole in the files, so whatever is held stays held.
      if (!dead && !Number.isFinite(s.px[d]!)) continue;
      const price = markOf(s, d);
      const held = ((units.get(s) ?? 0) * price) / start;
      const want = dead ? 0 : (target.get(s) ?? 0);
      if (want === held) continue;
      if (want !== 0 && held !== 0 && Math.abs(want - held) <= RESIZE * Math.abs(held)) continue;
      pay(s, Math.abs(want - held) * start);
      if (want === 0) units.delete(s);
      else units.set(s, (want * start) / price);
    }

    let gross = 0;
    for (const [s, u] of units) {
      gross += Math.abs(u * markOf(s, d)) / start;
      out.coinDays++;
      if (s.fundMissing[d]) out.fundingMissingDays++;
      const paid = u * s.fund[d]!;
      out.funding += paid / start;
      book(s, u * (markOf(s, d + 1) - markOf(s, d)) - paid);
    }
    const held = [...units.keys()].map((s) => s.binance);
    if (d === cfg.toDay) for (const [s, u] of units) pay(s, Math.abs(u * markOf(s, d + 1)));
    equity += pnl;
    out.days.push({ day: d, ret: pnl / start, gross, turnover, held });
  }
  return out;
}
