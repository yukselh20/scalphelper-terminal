import { axisFormat, builtinTemplate, formatValue, type AlertRule, type AxisFormat, type Candle, type CoinFormat, type IndicatorInstance } from '@scalphelper/shared';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { bullishCloses, fromCloses } from '../../../../packages/shared/src/indicators/testSeries';
import { doneTrade } from '../../../../packages/shared/src/testTrades';
import type { AlertLine } from './alertLines';
import { DOWN_COLOR, PaneEngine, UP_COLOR, type ChartPort, type MarkShape, type Point, type SeriesPort } from './paneEngine';

// Vitest runs from the repository root.
const fixture = (name: string): any[][] => JSON.parse(readFileSync(join(process.cwd(), 'fixtures', name), 'utf8'));
const toCandles = (rows: any[][]): Candle[] => rows.map((r) => ({ t: r[0] / 1000, o: Number(r[1]), h: Number(r[2]), l: Number(r[3]), c: Number(r[4]), v: Number(r[5]) }));
const BTC_BARS = toCandles(fixture('klines.BTCUSDT.1h.1000.json')).slice(-300);
const PEPE_BARS = toCandles(fixture('klines.1000PEPEUSDT.5m.json'));
const BTC: CoinFormat = { priceDecimals: 1, qtyDecimals: 3 };
const PEPE: CoinFormat = { priceDecimals: 7, qtyDecimals: 0 };

class FakeSeries implements SeriesPort {
  data: Point[] = [];
  format: AxisFormat | null = null;
  removed = false;
  setDataCalls = 0;
  updates: Point[] = [];
  guides: number[] = [];
  constructor(
    readonly kind: string,
    readonly pane: number,
    readonly style: Record<string, unknown>,
  ) {}
  setData(points: Point[]) {
    this.data = [...points];
    this.setDataCalls++;
  }
  update(point: Point) {
    this.updates.push(point);
    const last = this.data[this.data.length - 1];
    if (last && last.time === point.time) this.data[this.data.length - 1] = point;
    else this.data.push(point);
  }
  setFormat(format: AxisFormat) {
    this.format = format;
  }
  remove() {
    this.removed = true;
  }
}

class FakePort implements ChartPort {
  series: FakeSeries[] = [];
  fills: { upper: FakeSeries; lower: FakeSeries; removed: boolean }[] = [];
  weights: number[] = [];
  autoScaleResets: number[] = [];
  latestBars: [number, number][] = [];
  addSeries(kind: 'candles' | 'line' | 'histogram', paneIndex: number, style: Record<string, unknown>) {
    const series = new FakeSeries(kind, paneIndex, style);
    this.series.push(series);
    return series;
  }
  addFill(upper: SeriesPort, lower: SeriesPort) {
    const fill = { upper: upper as FakeSeries, lower: lower as FakeSeries, removed: false };
    this.fills.push(fill);
    return { remove: () => void (fill.removed = true) };
  }
  addGuide(series: SeriesPort, value: number) {
    (series as FakeSeries).guides.push(value);
  }
  setPaneWeights(weights: number[]) {
    this.weights = weights;
  }
  resetAutoScale(paneCount: number) {
    this.autoScaleResets.push(paneCount);
  }
  showLatestBars(total: number, count: number) {
    this.latestBars.push([total, count]);
  }
  /** What each owner has drawn on each series, and every call. */
  marks = new Map<SeriesPort, Map<string, MarkShape[]>>();
  markCalls: { series: SeriesPort; owner: string; marks: MarkShape[] }[] = [];
  setMarks(series: SeriesPort, owner: string, marks: MarkShape[]) {
    this.markCalls.push({ series, owner, marks });
    if (!this.marks.has(series)) this.marks.set(series, new Map());
    this.marks.get(series)!.set(owner, marks);
  }
  alertCalls: { series: SeriesPort; lines: AlertLine[] }[] = [];
  setAlertLines(series: SeriesPort, lines: AlertLine[]) {
    this.alertCalls.push({ series, lines });
  }
  priceAt(y: number) {
    return y;
  }
  yOf(price: number) {
    return price;
  }
  marksOn(series: SeriesPort, owner: string): MarkShape[] {
    return this.marks.get(series)?.get(owner) ?? [];
  }
  live() {
    return this.series.filter((s) => !s.removed);
  }
  layout() {
    return this.live().map((s) => `${s.pane}:${s.kind}`);
  }
}

let n = 0;
const template = (): IndicatorInstance[] => builtinTemplate(() => `i${++n}`)[0]!.indicators;
function setup(instances = template(), coin = BTC, bars = BTC_BARS) {
  const port = new FakePort();
  const engine = new PaneEngine(port);
  engine.setCoin(coin);
  engine.setIndicators(instances);
  engine.load(bars, { resetView: true });
  return { port, engine, instances };
}
const lastValue = (s: FakeSeries) => s.data[s.data.length - 1]!;

describe('series formats', () => {
  it('derives the price format from the tick size and the volume format from the quantity decimals', () => {
    expect(axisFormat('price', PEPE)).toEqual({ type: 'price', precision: 7, minMove: 1e-7 });
    expect(axisFormat('price', BTC)).toEqual({ type: 'price', precision: 1, minMove: 0.1 });
    expect(axisFormat('volume', BTC)).toEqual({ type: 'volume', precision: 3 });
    expect(axisFormat('number', BTC)).toEqual({ type: 'number', precision: 2 });
  });

  it('writes values the same way for the axis and the legend', () => {
    expect(formatValue(axisFormat('price', PEPE), 0.0123456)).toBe('0.0123456');
    expect(formatValue(axisFormat('price', BTC), 73819.14)).toBe('73,819.1');
    expect(formatValue(axisFormat('volume', BTC), 81.2346)).toBe('81.235');
    expect(formatValue(axisFormat('volume', PEPE), 812.6)).toBe('813');
    expect(formatValue(axisFormat('volume', BTC), 81_234.567)).toBe('81.2K');
    expect(formatValue(axisFormat('volume', PEPE), 5_230_000_000)).toBe('5.23B');
    // Open interest is the main signal: one more digit, so a narrow range does not repeat a label.
    expect(formatValue(axisFormat('oi', BTC), 127_412.5)).toBe('127.4K');
    expect(formatValue(axisFormat('oi', PEPE), 18_923_400_000)).toBe('18.92B');
    expect(formatValue(axisFormat('oi', BTC), 81.2346)).toBe('81.235');
    expect(formatValue(axisFormat('number', BTC), 61.2345)).toBe('61.23');
    expect(formatValue(axisFormat('percent', BTC), 1.5)).toBe('1.50%');
    expect(formatValue(axisFormat('price', BTC), null)).toBe('–');
  });
});

describe('PaneEngine: structure', () => {
  it('builds the default pane: candles and BB on the price pane, then volume, OI, RSI, Stoch RSI', () => {
    const { port } = setup();
    expect(port.layout()).toEqual(['0:candles', '0:line', '0:line', '0:line', '1:histogram', '2:line', '3:line', '4:line', '4:line']);
    expect(port.weights).toEqual([3, 1, 1, 1, 1]);
    expect(port.fills).toHaveLength(1);
    expect(port.live()[6]!.guides).toEqual([70, 30]);
    expect(port.live()[7]!.guides).toEqual([80, 20]);
    expect(port.live()[0]!.data).toHaveLength(300);
    expect(port.live()[1]!.data).toHaveLength(300);
  });

  it('leaves a gap, not a zero, where an indicator has no value yet', () => {
    const { port } = setup();
    const basis = port.live()[1]!;
    expect(basis.data[0]).toEqual({ time: BTC_BARS[0]!.t });
    expect(basis.data[19]!.value).toBeCloseTo(BTC_BARS.slice(0, 20).reduce((s, b) => s + b.c, 0) / 20, 6);
  });

  it('closes the sub-pane of a hidden indicator and reopens it in place', () => {
    const { port, engine, instances } = setup();
    const hidden = instances.map((i) => (i.defId === 'oi' ? { ...i, visible: false } : i));
    engine.setIndicators(hidden);
    expect(port.layout()).toEqual(['0:candles', '0:line', '0:line', '0:line', '1:histogram', '2:line', '3:line', '3:line']);
    expect(port.weights).toEqual([3, 1, 1, 1]);
    engine.setIndicators(instances);
    expect(port.layout()).toEqual(['0:candles', '0:line', '0:line', '0:line', '1:histogram', '2:line', '3:line', '4:line', '4:line']);
    expect(port.live()[5]!.data).toHaveLength(300);
  });

  it('follows removal, reordering and additions', () => {
    const { port, engine, instances } = setup();
    const [bb, volume, oi, rsi, stoch] = instances as [IndicatorInstance, IndicatorInstance, IndicatorInstance, IndicatorInstance, IndicatorInstance];
    engine.setIndicators([bb, rsi, volume, stoch]);
    expect(port.layout()).toEqual(['0:candles', '0:line', '0:line', '0:line', '1:line', '2:histogram', '3:line', '3:line']);
    engine.setIndicators([rsi, volume, stoch, oi, { id: 'e1', defId: 'ema', params: { length: 50, source: 'close' }, visible: true }]);
    // Series are listed in creation order: RSI, volume, Stoch RSI, OI in their own panes, EMA on the price pane.
    expect(port.layout()).toEqual(['0:candles', '1:line', '2:histogram', '3:line', '3:line', '4:line', '0:line']);
    expect(port.fills.filter((f) => !f.removed)).toHaveLength(0);
    expect(port.live()[0]!.setDataCalls).toBe(1); // the candle series is never rebuilt
  });

  it('recomputes on a parameter change without rebuilding the series', () => {
    const { port, engine, instances } = setup();
    const created = port.series.length;
    const before = lastValue(port.live()[1]!).value;
    engine.setIndicators(instances.map((i) => (i.defId === 'bb' ? { ...i, params: { ...i.params, length: 50 } } : i)));
    expect(port.series).toHaveLength(created);
    expect(lastValue(port.live()[1]!).value).not.toBe(before);
  });

  it('shows an indicator it does not know as unavailable, with no series', () => {
    const { port, engine } = setup([{ id: 'x', defId: 'my-script', params: {}, visible: true }]);
    expect(port.layout()).toEqual(['0:candles']);
    expect(engine.legend(null)).toEqual([expect.objectContaining({ instanceId: 'x', label: 'my-script', unavailable: true, values: [] })]);
  });

  it('draws a ten-bar coin with every default indicator, with dashes in the legend', () => {
    const { port, engine } = setup(template(), BTC, BTC_BARS.slice(-10));
    expect(port.layout()).toHaveLength(9);
    const rows = engine.legend(null);
    expect(rows.find((r) => r.label === 'RSI 14')!.values.map((v) => v.text)).toEqual(['–']);
    expect(rows.find((r) => r.label === 'BB 20 2')!.values.map((v) => v.text)).toEqual(['–', '–', '–']);
    expect(rows.find((r) => r.label === 'Vol')!.values[0]!.text).not.toBe('–');
    expect(() => engine.applyBar({ ...BTC_BARS.at(-1)!, c: 1 })).not.toThrow();
  });

  it('copes with no bars at all', () => {
    const { engine } = setup(template(), BTC, []);
    expect(engine.lastBar()).toBeNull();
    expect(engine.ohlc(null).bar).toBeNull();
    expect(() => engine.applyOi(Date.now(), 5)).not.toThrow();
  });
});

describe('PaneEngine: coin change on reused charts', () => {
  it('BTC -> 1000PEPE: every series takes PEPE\'s format, on the price axis, the legend and the OI pane', () => {
    const { port, engine } = setup();
    const [candles, basis, upper, lower, volume, oi, rsi] = port.live() as [FakeSeries, FakeSeries, FakeSeries, FakeSeries, FakeSeries, FakeSeries, FakeSeries];
    const t = BTC_BARS.at(-1)!.t;
    engine.setOiHistory([{ t, oi: 81_234.567 }]);
    expect(candles.format).toEqual({ type: 'price', precision: 1, minMove: 0.1 });
    expect(oi.format).toEqual({ type: 'volume', precision: 3, digits: 4 });
    expect(engine.ohlc(null).texts[3]).toMatch(/^\d{2,3},\d{3}\.\d$/);

    engine.setCoin(PEPE);
    engine.load(PEPE_BARS, { resetView: true });
    engine.setOiHistory([{ t: PEPE_BARS.at(-1)!.t, oi: 812.4 }]);

    const pepePrice = { type: 'price', precision: 7, minMove: 1e-7 };
    for (const series of [candles, basis, upper, lower]) expect(series.format).toEqual(pepePrice);
    expect(oi.format).toEqual({ type: 'volume', precision: 0, digits: 4 });
    expect(volume.format).toEqual({ type: 'volume', precision: 0 });
    expect(rsi.format).toEqual({ type: 'number', precision: 2 });
    expect(port.series.every((s) => !s.removed)).toBe(true); // the same chart instances

    // Legend: PEPE's seven price decimals, and its whole-coin open interest.
    expect(engine.ohlc(null).texts.every((text) => /^0\.\d{7}$/.test(text))).toBe(true);
    const rows = engine.legend(null);
    expect(rows.find((r) => r.label === 'BB 20 2')!.values.every((v) => /^0\.\d{7}$/.test(v.text))).toBe(true);
    expect(rows.find((r) => r.label === 'OI')!.values[0]!.text).toBe('812');
    // And nothing of BTC is left on screen.
    expect(candles.data).toHaveLength(PEPE_BARS.length);
    expect(lastValue(candles).close).toBe(PEPE_BARS.at(-1)!.c);
  });

  it('resets auto-scale on every pane and shows the latest 100 bars', () => {
    const { port, engine } = setup();
    port.autoScaleResets.length = 0;
    port.latestBars.length = 0;
    engine.setCoin(PEPE);
    engine.load(PEPE_BARS, { resetView: true });
    expect(port.autoScaleResets).toEqual([5]);
    expect(port.latestBars).toEqual([[120, 100]]);
  });

  it('drops the old coin\'s open interest', () => {
    const { port, engine } = setup();
    engine.setOiHistory(BTC_BARS.slice(-5).map((b) => ({ t: b.t, oi: 80_000 })));
    engine.load(PEPE_BARS, { resetView: true });
    expect(port.live()[5]!.data.every((p) => p.value === undefined)).toBe(true);
    expect(engine.legend(null).find((r) => r.label === 'OI')!.values[0]!.text).toBe('–');
  });

  it('applies the format again when the symbol details arrive later', () => {
    const port = new FakePort();
    const engine = new PaneEngine(port);
    engine.setIndicators(template());
    engine.load(PEPE_BARS, { resetView: true });
    expect(port.live()[0]!.format).toEqual({ type: 'price', precision: 2, minMove: 0.01 });
    engine.setCoin(PEPE);
    expect(port.live()[0]!.format).toEqual({ type: 'price', precision: 7, minMove: 1e-7 });
    expect(port.live()[1]!.format).toEqual({ type: 'price', precision: 7, minMove: 1e-7 });
  });

  it('leaves scale and range alone on deepening, on a reconnect reload, on live bars and on OI', () => {
    const { port, engine } = setup(template(), BTC, BTC_BARS.slice(-100));
    port.autoScaleResets.length = 0;
    port.latestBars.length = 0;
    engine.load(BTC_BARS, { resetView: false }); // deepening / reload
    const last = BTC_BARS.at(-1)!;
    engine.applyBar({ ...last, c: last.c + 5 });
    engine.applyBar({ ...last, t: last.t + 3600 });
    engine.applyOi((last.t + 3600) * 1000 + 5000, 80_000);
    engine.setOiHistory([{ t: last.t, oi: 79_000 }]);
    engine.setIndicators(template());
    expect(port.autoScaleResets).toEqual([]);
    expect(port.latestBars).toEqual([]);
    expect(port.live()[0]!.data).toHaveLength(301);
  });

  it('keeps the open interest when the history is deepened', () => {
    const { port, engine } = setup(template(), BTC, BTC_BARS.slice(-100));
    engine.setOiHistory(BTC_BARS.slice(-3).map((b, i) => ({ t: b.t, oi: 80_000 + i })));
    engine.load(BTC_BARS, { resetView: false });
    expect(lastValue(port.live()[5]!).value).toBe(80_002);
  });
});

describe('PaneEngine: live updates', () => {
  it('updates the last point of every plot when the last bar changes', () => {
    const { port, engine } = setup();
    const last = BTC_BARS.at(-1)!;
    const basisBefore = lastValue(port.live()[1]!).value!;
    const drawsBefore = port.live()[1]!.setDataCalls;
    expect(engine.applyBar({ ...last, c: last.c + 500, h: last.h + 500 })).toBe('updated');
    const [candles, basis, , , volume, , rsi] = port.live();
    expect(lastValue(candles!)).toMatchObject({ time: last.t, close: last.c + 500 });
    expect(lastValue(basis!).value).toBeCloseTo(basisBefore + 25, 6); // one of 20 closes moved by 500
    expect(basis!.setDataCalls).toBe(drawsBefore); // only the last point was touched
    expect(basis!.updates).toHaveLength(1);
    expect(lastValue(volume!).value).toBe(last.v);
    expect(lastValue(rsi!).time).toBe(last.t);
    expect(candles!.data).toHaveLength(300);
  });

  it('appends a new bar to every plot', () => {
    const { port, engine } = setup();
    const last = BTC_BARS.at(-1)!;
    expect(engine.applyBar({ ...last, t: last.t + 3600 })).toBe('appended');
    for (const series of port.live()) {
      expect(series.data).toHaveLength(301);
      expect(lastValue(series).time).toBe(last.t + 3600);
    }
    expect(engine.lastBar()!.t).toBe(last.t + 3600);
  });

  it('ignores a bar older than the last one', () => {
    const { port, engine } = setup();
    expect(engine.applyBar(BTC_BARS.at(-5)!)).toBe('ignored');
    expect(port.live()[0]!.updates).toEqual([]);
  });

  it('redraws a repainting indicator whole when a bar is added, and only then', () => {
    const { port, engine } = setup([{ id: 'l', defId: 'linreg', params: { length: 100, deviation: 2, source: 'close' }, visible: true }]);
    const mid = port.live()[1]!;
    const last = BTC_BARS.at(-1)!;
    const draws = mid.setDataCalls;
    engine.applyBar({ ...last, c: last.c + 1 });
    expect(mid.setDataCalls).toBe(draws + 1); // every point of the fitted line moves with the last close
    engine.applyBar({ ...last, t: last.t + 3600 });
    expect(mid.setDataCalls).toBe(draws + 2);
    expect(mid.data[mid.data.length - 101]).toEqual({ time: BTC_BARS.at(-100)!.t }); // the window moved on by one bar
  });

  it('colours volume by bar direction', () => {
    const { port } = setup();
    const volume = port.live()[4]!;
    const i = BTC_BARS.findIndex((b) => b.c < b.o);
    const j = BTC_BARS.findIndex((b) => b.c > b.o);
    expect(volume.data[i]!.color).not.toBe(volume.data[j]!.color);
    expect(volume.data[i]!.color).toMatch(/^#/);
  });
});

describe('PaneEngine: open interest', () => {
  it('puts history points on candle times and ignores points for bars it does not have', () => {
    const { port, engine } = setup();
    const [a, b] = BTC_BARS.slice(-2) as [Candle, Candle];
    engine.setOiHistory([{ t: 1, oi: 5 }, { t: a.t, oi: 100 }, { t: b.t, oi: 110 }]);
    const oi = port.live()[5]!;
    expect(oi.data).toHaveLength(300);
    expect(oi.data.slice(-2)).toEqual([{ time: a.t, value: 100 }, { time: b.t, value: 110 }]);
    expect(oi.data[0]).toEqual({ time: BTC_BARS[0]!.t });
  });

  it('applies a live poll to the last bar only, and history does not overwrite it', () => {
    const { port, engine } = setup();
    const last = BTC_BARS.at(-1)!;
    engine.applyOi(last.t * 1000 + 60_000, 123);
    expect(lastValue(port.live()[5]!)).toEqual({ time: last.t, value: 123 });
    engine.setOiHistory([{ t: last.t, oi: 99 }, { t: BTC_BARS.at(-2)!.t, oi: 98 }]);
    expect(port.live()[5]!.data.slice(-2).map((p) => p.value)).toEqual([98, 123]);
    engine.applyOi((last.t - 7200) * 1000, 5); // a poll from before the last bar: not ours
    expect(lastValue(port.live()[5]!).value).toBe(123);
  });

  it('starts a new bar with the previous bar\'s open interest until the next poll', () => {
    const { port, engine } = setup();
    const last = BTC_BARS.at(-1)!;
    engine.applyOi(last.t * 1000 + 1000, 123);
    engine.applyBar({ ...last, t: last.t + 3600 });
    expect(lastValue(port.live()[5]!)).toEqual({ time: last.t + 3600, value: 123 });
  });
});

describe('PaneEngine: legend', () => {
  it('gives the last bar by default and the hovered bar when asked', () => {
    const { engine } = setup();
    const last = BTC_BARS.at(-1)!;
    const hovered = BTC_BARS.at(-40)!;
    expect(engine.ohlc(null).bar).toEqual(last);
    expect(engine.ohlc(hovered.t).bar).toEqual(hovered);
    expect(engine.ohlc(12345).bar).toEqual(last); // a time with no bar
    expect(engine.ohlc(hovered.t).changePct).toBeCloseTo((hovered.c / hovered.o - 1) * 100, 9);
    const rows = engine.legend(hovered.t);
    expect(rows.map((r) => r.label)).toEqual(['BB 20 2', 'Vol', 'OI', 'RSI 14', 'Stoch RSI 14 14 3 3']);
    expect(rows.map((r) => r.placement)).toEqual(['overlay', 'pane', 'pane', 'pane', 'pane']);
    expect(rows[1]!.values[0]!.text).toBe(formatValue(axisFormat('volume', BTC), hovered.v));
    expect(rows[3]!.values[0]!.text).toMatch(/^\d{1,2}\.\d{2}$/);
    expect(rows[4]!.values).toHaveLength(2);
  });

  it('lists a hidden indicator, marked hidden, with no values', () => {
    const { engine, instances } = setup();
    engine.setIndicators(instances.map((i) => (i.defId === 'rsi' ? { ...i, visible: false } : i)));
    expect(engine.legend(null).find((r) => r.label === 'RSI 14')).toMatchObject({ visible: false, values: [] });
  });
});

describe('PaneEngine: legend sub-pane index', () => {
  it('gives 0 to overlays and the sub-pane index to each visible sub-pane indicator', () => {
    const { engine } = setup();
    expect(engine.legend(null).map((r) => [r.label, r.paneIndex])).toEqual([
      ['BB 20 2', 0],
      ['Vol', 1],
      ['OI', 2],
      ['RSI 14', 3],
      ['Stoch RSI 14 14 3 3', 4],
    ]);
  });

  it('follows a move of a sub-pane indicator', () => {
    const { engine, instances } = setup();
    const order = [instances[0]!, instances[1]!, instances[3]!, instances[2]!, instances[4]!];
    engine.setIndicators(order);
    expect(engine.legend(null).map((r) => r.paneIndex)).toEqual([0, 1, 2, 3, 4]);
    expect(engine.legend(null).map((r) => r.label)).toEqual(['BB 20 2', 'Vol', 'RSI 14', 'OI', 'Stoch RSI 14 14 3 3']);
  });

  it('gives 0 to a hidden sub-pane indicator and closes the gap after it', () => {
    const { engine, instances } = setup();
    engine.setIndicators(instances.map((i) => (i.defId === 'oi' ? { ...i, visible: false } : i)));
    expect(engine.legend(null).map((r) => r.paneIndex)).toEqual([0, 1, 0, 2, 3]);
  });

  it('gives 0 to an unknown indicator', () => {
    const { engine, instances } = setup();
    engine.setIndicators([...instances, { id: 'x', defId: 'my-script', params: {}, visible: true }]);
    expect(engine.legend(null).at(-1)!.paneIndex).toBe(0);
  });
});

describe('PaneEngine: divergence marks', () => {
  const BARS = fromCloses(bullishCloses()); // a bullish divergence: pivots 39 and 55, confirmed at 57
  const rsiOn = (id = 'rsi1', visible = true): IndicatorInstance => ({ id, defId: 'rsi', params: { div: true }, visible });
  const stochOn = (id = 'st1', visible = true): IndicatorInstance => ({ id, defId: 'stochrsi', params: { div: true }, visible });
  const candles = (port: FakePort) => port.series[0]!;
  const plot = (port: FakePort, pane: number) => port.live().find((s) => s.pane === pane && s.kind === 'line')!;

  it('sets marks on the candle series and on the indicator plot, with times and the theme colours', () => {
    const { port } = setup([rsiOn()], BTC, BARS);
    expect(port.marksOn(candles(port), 'rsi1')).toEqual([
      {
        id: `bull:${BARS[39]!.t}:${BARS[55]!.t}:price`,
        from: { time: BARS[39]!.t, value: BARS[39]!.l },
        to: { time: BARS[55]!.t, value: BARS[55]!.l },
        color: UP_COLOR,
        dashed: false,
        label: { time: BARS[57]!.t, text: 'RSI Bull', source: 'RSI', kind: 'Bull' },
      },
    ]);
    const onPlot = port.marksOn(plot(port, 1), 'rsi1');
    expect(onPlot.map((m) => [m.label?.text, m.color])).toEqual([['Bull', UP_COLOR]]);
    expect(DOWN_COLOR).not.toBe(UP_COLOR);
  });

  it('does not call setMarks again when a tick changes the last bar but not the marks', () => {
    const { port, engine } = setup([rsiOn()], BTC, BARS);
    const calls = port.markCalls.length;
    const last = BARS.at(-1)!;
    for (const c of [last.c + 0.1, last.c - 5, last.c + 3]) engine.applyBar({ ...last, c, l: Math.min(last.l, c), h: Math.max(last.h, c) });
    expect(port.markCalls.length).toBe(calls);
  });

  it('sets marks again when a closed bar confirms a new divergence', () => {
    const { port, engine } = setup([rsiOn()], BTC, BARS.slice(0, 58));
    expect(port.marksOn(candles(port), 'rsi1')).toEqual([]);
    engine.applyBar(BARS[58]!); // bar 57 has closed: the pivot at 55 is confirmed
    expect(port.marksOn(candles(port), 'rsi1')).toHaveLength(1);
  });

  it("clears an indicator's marks from the candle series when it is hidden, and when it is removed", () => {
    const { port, engine } = setup([rsiOn()], BTC, BARS);
    engine.setIndicators([rsiOn('rsi1', false)]);
    expect(port.marksOn(candles(port), 'rsi1')).toEqual([]);
    engine.setIndicators([rsiOn()]);
    expect(port.marksOn(candles(port), 'rsi1')).toHaveLength(1);
    engine.setIndicators([]);
    expect(port.marksOn(candles(port), 'rsi1')).toEqual([]);
  });

  it('keeps the marks of a second indicator on the candle series when the first is hidden', () => {
    const { port, engine } = setup([rsiOn(), stochOn()], BTC, BARS);
    expect(port.marksOn(candles(port), 'st1')).toHaveLength(1);
    engine.setIndicators([rsiOn('rsi1', false), stochOn()]);
    expect(port.marksOn(candles(port), 'rsi1')).toEqual([]);
    expect(port.marksOn(candles(port), 'st1').map((m) => m.label?.text)).toEqual(['Stoch RSI Bull']);
    expect(port.marksOn(plot(port, 1), 'st1')).toHaveLength(1);
  });

  it('draws no marks when div is off', () => {
    const { port } = setup([{ ...rsiOn(), params: { div: false } }], BTC, BARS);
    expect(port.markCalls).toEqual([]);
  });

  it('redraws marks with the new prices when a new coin has a divergence between the same bar times', () => {
    const { port, engine } = setup([rsiOn()], BTC, BARS);
    const scaled = BARS.map((c) => ({ ...c, o: c.o * 3, h: c.h * 3, l: c.l * 3, c: c.c * 3 }));
    engine.load(scaled, { resetView: true });
    const [mark] = port.marksOn(candles(port), 'rsi1');
    expect(mark!.from.value).toBe(scaled[39]!.l);
    expect(mark!.to.value).toBe(scaled[55]!.l);
  });

  it('clears every mark before the recompute on load with resetView', () => {
    const { port, engine } = setup([rsiOn()], BTC, BARS);
    const before = port.markCalls.length;
    engine.load(BARS, { resetView: true });
    const calls = port.markCalls.slice(before);
    expect(calls.filter((c) => c.marks.length === 0).map((c) => c.series)).toEqual(expect.arrayContaining([candles(port), plot(port, 1)]));
    expect(port.marksOn(candles(port), 'rsi1')).toHaveLength(1);
  });

  it('redraws oscillator marks at the new values when the RSI length changes', () => {
    const { port, engine } = setup([rsiOn()], BTC, BARS);
    expect(port.marksOn(plot(port, 1), 'rsi1')).toHaveLength(1);
    engine.setIndicators([{ ...rsiOn(), params: { div: true, length: 7 } }]);
    const series = plot(port, 1);
    const marks = port.marksOn(series, 'rsi1');
    expect(marks.length).toBeGreaterThan(0);
    const at = (t: number) => series.data.find((p) => p.time === t)?.value;
    for (const m of marks) {
      expect(m.from.value).toBe(at(m.from.time));
      expect(m.to.value).toBe(at(m.to.time));
    }
  });

  it('clears and redraws marks on load with a new coin', () => {
    const { port, engine } = setup([rsiOn()], BTC, BARS);
    engine.load(PEPE_BARS.slice(0, 20), { resetView: true }); // too few bars for any divergence
    expect(port.marksOn(candles(port), 'rsi1')).toEqual([]);
    engine.load(BARS, { resetView: true });
    expect(port.marksOn(candles(port), 'rsi1')).toHaveLength(1);
  });
});

describe('PaneEngine alert lines', () => {
  const rule = (id: string, symbol: string, level: number, enabled = true): AlertRule => ({
    id,
    kind: 'price',
    name: 'Price',
    enabled,
    scope: { kind: 'coin', symbol },
    params: { level, direction: 'up', repeat: false },
    cooldownMs: 3_600_000,
    createdAt: 0,
  });

  it("draws the shown coin's enabled price alerts on the candle series, in the coin's format", () => {
    const { port, engine } = setup(template(), BTC, BTC_BARS);
    engine.showAlertsFor('BTCUSDT_PERP');
    engine.setAlertRules([rule('a', 'BTCUSDT_PERP', 95_000), rule('b', 'ETHUSDT_PERP', 3000)]);
    const last = port.alertCalls.at(-1)!;
    expect(last.series).toBe(port.series[0]);
    expect(last.lines).toEqual([{ id: 'a', price: 95_000, label: 'alert 95,000.0 ↑' }]);
    expect(engine.alertLines()).toEqual(last.lines);
  });

  it("removes a fired one-shot's line when the rules are read again, and sends nothing when nothing changed", () => {
    const { port, engine } = setup(template(), BTC, BTC_BARS);
    engine.showAlertsFor('BTCUSDT_PERP');
    engine.setAlertRules([rule('a', 'BTCUSDT_PERP', 95_000), rule('b', 'BTCUSDT_PERP', 90_000)]);
    const calls = port.alertCalls.length;
    engine.setAlertRules([rule('a', 'BTCUSDT_PERP', 95_000), rule('b', 'BTCUSDT_PERP', 90_000)]);
    expect(port.alertCalls).toHaveLength(calls);
    // Another window moved one line and the server switched the other off when it fired.
    engine.setAlertRules([rule('a', 'BTCUSDT_PERP', 96_000), rule('b', 'BTCUSDT_PERP', 90_000, false)]);
    expect(port.alertCalls.at(-1)!.lines).toEqual([{ id: 'a', price: 96_000, label: 'alert 96,000.0 ↑' }]);
  });

  it('a preview moves a line while it is dragged, until cleared', () => {
    const { port, engine } = setup(template(), BTC, BTC_BARS);
    engine.showAlertsFor('BTCUSDT_PERP');
    engine.setAlertRules([rule('a', 'BTCUSDT_PERP', 95_000)]);
    engine.previewAlert('a', 94_000);
    expect(port.alertCalls.at(-1)!.lines).toEqual([{ id: 'a', price: 94_000, label: 'alert 94,000.0 ↑' }]);
    engine.previewAlert('a', null);
    expect(port.alertCalls.at(-1)!.lines).toEqual([{ id: 'a', price: 95_000, label: 'alert 95,000.0 ↑' }]);
  });

  it("shows a new coin's own lines, and labels them again in its format", () => {
    const { port, engine } = setup(template(), BTC, BTC_BARS);
    engine.setAlertRules([rule('a', 'BTCUSDT_PERP', 95_000), rule('p', '1000PEPEUSDT_PERP', 0.0123)]);
    engine.showAlertsFor('BTCUSDT_PERP');
    engine.showAlertsFor('1000PEPEUSDT_PERP');
    engine.setCoin(PEPE);
    expect(port.alertCalls.at(-1)!.lines).toEqual([{ id: 'p', price: 0.0123, label: 'alert 0.0123000 ↑' }]);
  });

  it('draws the stops of open trades next to the alerts, follows a move and a drag, and drops a closed trade', () => {
    const { port, engine } = setup(template(), BTC, BTC_BARS);
    const trade = doneTrade(1, 0, 0, { symbol: 'BTCUSDT_PERP', stop: 94_000, exit: null, result: null });
    const stop = (price: number, text: string) => ({ id: 'stop:trade-1', price, label: `paper long stop ${text}`, kind: 'stop' });
    const alert = { id: 'a', price: 95_000, label: 'alert 95,000.0 ↑' };
    engine.showAlertsFor('BTCUSDT_PERP');
    engine.setAlertRules([rule('a', 'BTCUSDT_PERP', 95_000)]);
    engine.setTrades([trade]);
    expect(port.alertCalls.at(-1)!.lines).toEqual([alert, stop(94_000, '94,000.0')]);
    // A right-click or drag of an alert never finds a stop.
    expect(engine.alertLines()).toEqual([alert]);
    expect(engine.stopLines()).toEqual([stop(94_000, '94,000.0')]);
    engine.previewStop('trade-1', 94_500);
    expect(port.alertCalls.at(-1)!.lines[1]).toEqual(stop(94_500, '94,500.0'));
    engine.previewStop('trade-1', null);
    expect(port.alertCalls.at(-1)!.lines[1]).toEqual(stop(94_000, '94,000.0'));
    engine.setTrades([{ ...trade, stopMoves: [{ t: 1, from: 94_000, to: 94_800 }] }]);
    expect(port.alertCalls.at(-1)!.lines[1]).toEqual(stop(94_800, '94,800.0'));
    engine.setTrades([{ ...trade, exit: doneTrade(1, 0, 0).exit }]);
    expect(port.alertCalls.at(-1)!.lines).toEqual([alert]);
    engine.setTrades([trade]);
    engine.showAlertsFor('1000PEPEUSDT_PERP');
    expect(port.alertCalls.at(-1)!.lines).toEqual([]);
  });
});
