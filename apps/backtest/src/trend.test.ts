import { describe, expect, it } from 'vitest';
import { selectUniverse, simulate, targetWeights, type SimConfig } from './trend';
import type { DaySegment } from './trendData';

const DAY = 86_400_000;
const BAR = 900_000;
const D0 = Date.UTC(2021, 8, 1);
const N = 260;
/** 2022-01-01 on the axis. */
const START = 122;
const cfg = (over: Partial<SimConfig> = {}): SimConfig => ({ axis: { startMs: D0, days: N }, fromDay: START, toDay: START + 20, costRate: 0, mode: 'long', topN: 30, ...over });

/** One coin: `price(i)` is both its 00:00 close and its 00:15 open on day i, unless `px` is given. */
function coin(name: string, price: (i: number) => number, over: { px?: (i: number) => number; qv?: number; fund?: (i: number) => number; startDay?: number; endMs?: number } = {}): DaySegment {
  const a = (f: (i: number) => number) => Float64Array.from({ length: N + 1 }, (_, i) => f(i));
  const start = over.startDay ?? 0;
  const px = over.px ?? price;
  return {
    binance: name,
    startMs: D0 + start * DAY,
    endMs: over.endMs ?? D0 + N * DAY,
    close: a((i) => (i <= start ? NaN : price(i))),
    px: a((i) => (i < start ? NaN : px(i))),
    qv: a((i) => (i < start ? 0 : (over.qv ?? 100))),
    fund: a(over.fund ?? (() => 0)),
    fundMissing: new Uint8Array(N + 1),
  };
}
const wiggle = (i: number) => 1 + 0.02 * (i % 2);
const up = (i: number) => 100 * 1.003 ** i * wiggle(i);
const down = (i: number) => 100 * 0.997 ** i * wiggle(i);

/** The registered weight, worked out separately: sample deviation of 30 daily returns. */
function weightOf(price: (i: number) => number, i: number): number {
  const r = Array.from({ length: 30 }, (_, k) => price(i - k) / price(i - k - 1) - 1);
  const m = r.reduce((a, b) => a + b, 0) / 30;
  const sd = Math.sqrt(r.reduce((a, b) => a + (b - m) ** 2, 0) / 29);
  return 0.1 / (sd * Math.sqrt(365)) / 30;
}

describe('selectUniverse', () => {
  it('takes the highest trailing 30-day volume, ignoring volume from the day itself on', () => {
    const a = coin('A', up, { qv: 100 });
    const b = coin('B', up, { qv: 200 });
    const c = coin('C', up, { qv: 50 });
    for (let i = START; i <= N; i++) c.qv[i] = 1e9;
    c.qv[START - 31] = 1e9;
    expect(selectUniverse([a, b, c], START, D0, 2).map((s) => s.binance)).toEqual(['B', 'A']);
  });

  it('needs 120 days of history', () => {
    const list = [coin('OLD', up, { startDay: START - 120 }), coin('NEW', up, { startDay: START - 119, qv: 1e6 })];
    expect(selectUniverse(list, START, D0, 30).map((s) => s.binance)).toEqual(['OLD']);
  });

  it('includes a coin that will be delisted later and leaves out one already dead', () => {
    const list = [coin('LATER', up, { endMs: D0 + (START + 3) * DAY }), coin('DEAD', up, { endMs: D0 + START * DAY, qv: 1e6 })];
    expect(selectUniverse(list, START, D0, 30).map((s) => s.binance)).toEqual(['LATER']);
  });
});

describe('targetWeights', () => {
  it('10 % / annualised 30-day volatility / 30, long above the close 28 days ago, else flat', () => {
    const w = targetWeights([coin('U', up), coin('D', down)], START, 'long');
    expect(w[0]).toBeCloseTo(weightOf(up, START), 12);
    expect(w[1]).toBe(0);
  });

  it('is flat when the close equals the one 28 days ago', () => {
    const flat = (i: number) => 100 * wiggle(i);
    expect(targetWeights([coin('F', flat)], START, 'long')).toEqual([0]);
    expect(targetWeights([coin('F', flat)], START, 'longShort')).toEqual([0]);
  });

  it('benchmark is always long, long/short goes short', () => {
    expect(targetWeights([coin('D', down)], START, 'always')[0]).toBeCloseTo(weightOf(down, START), 12);
    expect(targetWeights([coin('D', down)], START, 'longShort')[0]).toBeCloseTo(-weightOf(down, START), 12);
  });

  it('scales the whole book down to a gross of 1', () => {
    const calm = (k: number) => (i: number) => 100 * 1.0001 ** i * (1 + 0.0002 * ((i + k) % 2));
    const w = targetWeights([coin('A', calm(0)), coin('B', calm(1))], START, 'always');
    expect(w[0]! + w[1]!).toBeCloseTo(1, 12);
  });
});

describe('simulate', () => {
  it('trades at the 00:15 open, not at the 00:00 close the signal used', () => {
    // The 00:15 price of the first day is 10 % above the close: that jump must not be earned.
    const s = coin('A', up, { px: (i) => (i === START ? up(i) * 1.1 : up(i)) });
    const r = simulate([s], cfg());
    expect(r.days[0]!.ret).toBeCloseTo(weightOf(up, START) * (up(START + 1) / (up(START) * 1.1) - 1), 12);
  });

  it('a day already decided does not move when all later data changes', () => {
    const k = START + 10;
    const base = [coin('A', up), coin('B', down), coin('C', (i) => 50 + 10 * Math.sin(i / 9))];
    const changed = base.map((s) => {
      const c = { ...s, close: s.close.slice(), px: s.px.slice(), qv: s.qv.slice(), fund: s.fund.slice() };
      // Day k's trade is decided on closes up to k and made at k's price; everything after is scrambled.
      for (let i = k + 1; i <= N; i++) {
        c.close[i] = 1 + ((i * 7919) % 100);
        c.px[i] = 1 + ((i * 104_729) % 100);
        c.fund[i] = 5;
      }
      for (let i = k; i <= N; i++) c.qv[i] = (i * 31) % 17;
      c.fund[k] = 5;
      return c;
    });
    for (const mode of ['long', 'always', 'longShort'] as const) {
      const a = simulate(base, cfg({ mode }));
      const b = simulate(changed, cfg({ mode }));
      expect(b.days.slice(0, 10).map((d) => d.ret)).toEqual(a.days.slice(0, 10).map((d) => d.ret));
      expect(b.days[10]!.gross).toBe(a.days[10]!.gross);
      expect(b.days[10]!.ret).not.toBe(a.days[10]!.ret);
    }
  });

  it('a long pays positive funding and a short receives it', () => {
    const fund = (i: number) => (i === START ? 0.001 * 100 : 0);
    const flatPx = () => 100;
    const long = coin('L', up, { px: flatPx, fund });
    const short = coin('S', down, { px: flatPx, fund });
    expect(simulate([long], cfg({ mode: 'longShort' })).days[0]!.ret).toBeCloseTo(-0.001 * weightOf(up, START), 12);
    expect(simulate([short], cfg({ mode: 'longShort' })).days[0]!.ret).toBeCloseTo(0.001 * weightOf(down, START), 12);
  });

  it('charges the cost on entry and on the final exit', () => {
    const s = coin('A', up, { px: () => 100 });
    const one = simulate([s], cfg({ toDay: START, costRate: 0.0007 }));
    expect(one.days).toHaveLength(1);
    expect(one.days[0]!.ret).toBeCloseTo(-2 * 0.0007 * weightOf(up, START), 12);
    expect(one.costs).toBeCloseTo(2 * 0.0007 * weightOf(up, START), 12);
  });

  it('a price move inside the 25 % band trades nothing; a target move beyond it resizes', () => {
    const calm = simulate([coin('A', up, { px: () => 100 })], cfg({ costRate: 0.0007 }));
    expect(calm.days.slice(1, -1).every((d) => d.turnover === 0)).toBe(true);
    // Volatility jumps on day START + 5, so the target falls by far more than 25 %.
    const jumpy = (i: number) => up(i) * (i >= START + 5 ? 1.3 : 1);
    const r = simulate([coin('A', jumpy, { px: () => 100 })], cfg({ costRate: 0.0007 }));
    expect(r.days[4]!.turnover).toBe(0);
    expect(r.days[5]!.turnover).toBeCloseTo(weightOf(jumpy, START) - weightOf(jumpy, START + 5), 4);
  });

  it('sells when the signal turns flat', () => {
    const turn = (i: number) => (i < START + 5 ? up(i) : up(i) * 0.5);
    const r = simulate([coin('A', turn)], cfg());
    expect(r.days[4]!.gross).toBeGreaterThan(0);
    expect(r.days[5]!.gross).toBe(0);
  });

  it('a delisted coin is closed at its last traded price, with the cost, and never held after', () => {
    // Stops trading during day START + 3 at 40 % of the day's price; the series carries that price.
    const last = up(START + 3) * 0.4;
    const price = (i: number) => (i > START + 3 ? last : up(i));
    const s = coin('A', price, { px: (i) => (i > START + 3 ? NaN : up(i)), endMs: D0 + (START + 3) * DAY + 40 * BAR });
    const r = simulate([s], cfg({ costRate: 0.0007 }));
    const before = r.days[2]!;
    expect(before.gross).toBeGreaterThan(0);
    expect(r.days[3]!.ret).toBeCloseTo(-0.6 * r.days[3]!.gross, 10);
    expect(r.days[4]!.gross).toBe(0);
    expect(r.days[4]!.ret).toBeLessThan(0);
    expect(r.days[4]!.ret).toBeCloseTo(-0.0007 * r.days[4]!.turnover, 12);
    expect(r.days.slice(5).every((d) => d.ret === 0)).toBe(true);
  });

  it('holds through an archive hole and books the whole move when prices return', () => {
    const hole = (i: number) => i === START + 3 || i === START + 4;
    const price = (i: number) => (hole(i) || i === START + 5 ? up(START + 2) : up(i));
    const s = coin('A', price, { px: (i) => (hole(i) ? NaN : up(i)) });
    const r = simulate([s], cfg());
    expect(r.days[3]!.ret).toBe(0);
    expect(r.days[4]!.ret).toBeGreaterThan(0);
    expect(r.days[3]!.turnover).toBe(0);
  });

  it('drops a coin at the monthly reselection and only then', () => {
    // 2022-02-01 is START + 31. B overtakes A in volume from START + 1 on.
    const a = coin('A', up, { qv: 100 });
    const b = coin('B', up, { qv: 1 });
    for (let i = START + 1; i <= N; i++) b.qv[i] = 1000;
    const r = simulate([a, b], cfg({ topN: 1, toDay: START + 40 }));
    expect(r.days[30]!.held).toEqual(['A']);
    expect(r.days[31]!.held).toEqual(['B']);
  });

  it('coin contributions add up to the sum of the daily returns', () => {
    const r = simulate([coin('A', up), coin('B', down), coin('C', (i) => 50 + 10 * Math.sin(i / 9))], cfg({ mode: 'longShort', costRate: 0.0007 }));
    const sum = [...r.contributions.values()].reduce((x, y) => x + y, 0);
    expect(sum).toBeCloseTo(r.days.reduce((x, d) => x + d.ret, 0), 12);
  });

  it('counts held coin-days without a funding file', () => {
    const s = coin('A', up);
    s.fundMissing[START + 2] = 1;
    expect(simulate([s], cfg()).fundingMissingDays).toBe(1);
  });
});
