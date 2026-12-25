import {
  DEFAULT_VISIBLE_BARS,
  FALLBACK_COIN_FORMAT,
  axisFormat,
  computeIndicator,
  formatValue,
  getIndicator,
  paramsLabel,
  type AlertRule,
  type AxisFormat,
  type Candle,
  type CoinFormat,
  type IndicatorDef,
  type IndicatorInstance,
  type Mark,
  type OiPoint,
  type TradeView,
} from '@scalphelper/shared';
import { linesFor, type AlertLine } from './alertLines';
import { stopLinesFor } from './stopLines';

/** One point of a series. A point with only `time` is a gap. */
export interface Point {
  time: number;
  value?: number;
  open?: number;
  high?: number;
  low?: number;
  close?: number;
  color?: string;
}

/** A line between two points, in chart times, as the port draws it. */
export interface MarkShape {
  id: string;
  from: { time: number; value: number };
  to: { time: number; value: number };
  /** UP_COLOR or DOWN_COLOR. */
  color: string;
  dashed: boolean;
  label?: { time: number; text: string; source?: string; kind?: string };
}

export interface SeriesPort {
  setData(points: Point[]): void;
  update(point: Point): void;
  setFormat(format: AxisFormat): void;
  remove(): void;
}

/**
 * The few things the engine needs from a chart. The real one wraps lightweight-charts (lwcPort.ts);
 * tests use a recording fake, so everything about what is drawn where is tested without a canvas.
 */
export interface ChartPort {
  addSeries(kind: 'candles' | 'line' | 'histogram', paneIndex: number, style: { color?: string; width?: number; lastValue?: boolean }): SeriesPort;
  /** Shading between two line series. */
  addFill(upper: SeriesPort, lower: SeriesPort, color: string): { remove(): void };
  /** A fixed horizontal level on a series' pane. */
  addGuide(series: SeriesPort, value: number): void;
  /** Relative heights of the panes, top to bottom. */
  setPaneWeights(weights: number[]): void;
  /** Turns auto-scale back on for the price scale of every pane. */
  resetAutoScale(paneCount: number): void;
  /** Shows the latest `count` of `total` bars. */
  showLatestBars(total: number, count: number): void;
  /**
   * Replaces what `owner` (an indicator instance id) drew on `series`; [] clears it. Removing the
   * series removes its marks too.
   */
  setMarks(series: SeriesPort, owner: string, marks: MarkShape[]): void;
  /** Replaces the price alert and stop lines on `series` (with an axis label); [] clears them. */
  setAlertLines(series: SeriesPort, lines: AlertLine[]): void;
  /** The candle series' price at `y`, px from the top of the price pane. */
  priceAt(y: number): number | null;
  /** Where `price` is on the price pane, px from its top. */
  yOf(price: number): number | null;
}

export interface LegendRow {
  instanceId: string;
  label: string;
  /** The definition is not known to this version of the app. */
  unavailable: boolean;
  visible: boolean;
  placement: 'overlay' | 'pane';
  /** The definition has parameters, so a settings dialog makes sense. */
  hasInputs: boolean;
  values: { text: string; color: string }[];
  /** Sub-pane of a visible sub-pane indicator; 0 for overlays and for hidden or unavailable rows. */
  paneIndex: number;
}

export const UP_COLOR = '#2fbf8f';
export const DOWN_COLOR = '#ef5d6b';

interface Drawn {
  instance: IndicatorInstance;
  def: IndicatorDef;
  series: Map<string, SeriesPort>;
  paneIndex: number;
  fills: { remove(): void }[];
  /** Latest computed values per plot, for the legend. */
  values: Record<string, (number | null)[]>;
  /** The marks last sent per series, ids and values, so unchanged marks are not sent again. */
  markKeys: Map<SeriesPort, string>;
}

const candlePoint = (c: Candle): Point => ({ time: c.t, open: c.o, high: c.h, low: c.l, close: c.c });

/**
 * Everything one chart pane shows, without touching a canvas: which series exist and in which
 * sub-pane, what data they hold, how their values are written for the current coin, and what the
 * legend says. Driven by `paneData` (bars and OI) and the tabs store (indicators, coin).
 */
export class PaneEngine {
  private readonly candleSeries: SeriesPort;
  private coin: CoinFormat = FALLBACK_COIN_FORMAT;
  private instances: IndicatorInstance[] = [];
  private structure = '';
  private drawn: Drawn[] = [];
  private paneCount = 1;
  private candles: Candle[] = [];
  private indexByTime = new Map<number, number>();
  private oi = new Map<number, number>();
  /** Bar whose OI came from the live poll (or was carried into a new bar): history must not replace it. */
  private liveOiTime: number | null = null;
  /** The coin whose price alerts are drawn: the one whose bars are shown. */
  private alertSymbol: string | null = null;
  private alertRules: AlertRule[] = [];
  /** Lines being dragged, at their dragged price. */
  private alertPreviews = new Map<string, number>();
  private alertsDrawn: AlertLine[] = [];
  /** Every journal trade; the open ones of the shown coin have their stop drawn. */
  private trades: TradeView[] = [];
  private stopPreviews = new Map<string, number>();
  private stopsDrawn: AlertLine[] = [];
  private alertKey = '';

  constructor(private readonly port: ChartPort) {
    this.candleSeries = port.addSeries('candles', 0, {});
    this.candleSeries.setFormat(axisFormat('price', this.coin));
  }

  /** The coin's number formats. Every series is set again, not only the candles. */
  setCoin(coin: CoinFormat): void {
    this.coin = coin;
    this.applyFormats();
    this.drawAlerts();
  }

  /** Every rule; the shown coin's enabled price rules are drawn. A fired one-shot is off, so its line goes. */
  setAlertRules(rules: AlertRule[]): void {
    this.alertRules = rules;
    this.drawAlerts();
  }

  /** The coin whose bars the pane now shows. */
  showAlertsFor(symbolId: string): void {
    this.alertSymbol = symbolId;
    this.alertPreviews.clear();
    this.stopPreviews.clear();
    this.drawAlerts();
  }

  /** Draws a line at a dragged price; null puts it back at its rule's level. */
  previewAlert(id: string, price: number | null): void {
    if (price === null) this.alertPreviews.delete(id);
    else this.alertPreviews.set(id, price);
    this.drawAlerts();
  }

  /** The alert lines as drawn now. */
  alertLines(): AlertLine[] {
    return this.alertsDrawn;
  }

  setTrades(trades: TradeView[]): void {
    this.trades = trades;
    this.drawAlerts();
  }

  /** Draws a trade's stop at a dragged price; null puts it back at its last stop. */
  previewStop(tradeId: string, price: number | null): void {
    if (price === null) this.stopPreviews.delete(tradeId);
    else this.stopPreviews.set(tradeId, price);
    this.drawAlerts();
  }

  /** The stop lines as drawn now. */
  stopLines(): AlertLine[] {
    return this.stopsDrawn;
  }

  priceFormat(): AxisFormat {
    return axisFormat('price', this.coin);
  }

  /** Sends the lines to the chart when they changed. */
  private drawAlerts(): void {
    const format = this.priceFormat();
    const lines =
      this.alertSymbol === null
        ? []
        : linesFor(
            this.alertSymbol,
            this.alertRules.map((rule) => {
              const dragged = this.alertPreviews.get(rule.id);
              return dragged === undefined || rule.kind !== 'price' ? rule : { ...rule, params: { ...rule.params, level: dragged } };
            }),
            format,
          );
    const trades = this.trades.map((trade) => {
      const dragged = this.stopPreviews.get(trade.id);
      return dragged === undefined ? trade : { ...trade, stop: dragged, stopMoves: [] };
    });
    const stops = this.alertSymbol === null ? [] : stopLinesFor(this.alertSymbol, trades, format);
    const key = JSON.stringify([lines, stops]);
    if (key === this.alertKey) return;
    this.alertKey = key;
    this.alertsDrawn = lines;
    this.stopsDrawn = stops;
    this.port.setAlertLines(this.candleSeries, [...lines, ...stops]);
  }

  /** The pane's indicator instances, in order. Series and sub-panes are rebuilt only when the structure changed. */
  setIndicators(instances: IndicatorInstance[]): void {
    const structure = instances.map((i) => `${i.id}:${i.defId}:${i.visible}`).join('|');
    this.instances = instances;
    if (structure !== this.structure) {
      this.structure = structure;
      this.rebuild();
    } else {
      for (const drawn of this.drawn) {
        const next = instances.find((i) => i.id === drawn.instance.id) ?? drawn.instance;
        if (JSON.stringify(next.params) !== JSON.stringify(drawn.instance.params)) this.clearMarks(drawn);
        drawn.instance = next;
      }
    }
    this.recompute('all');
  }

  /**
   * Replaces all bars. `resetView` is true for a new coin or timeframe and for a fresh mount: the
   * old open interest is dropped, every price scale goes back to auto-scale and the latest bars are
   * shown. It is false when the same pair gets a longer or refreshed history, which must not move
   * the view.
   */
  load(candles: Candle[], opts: { resetView: boolean }): void {
    this.candles = [...candles];
    this.indexByTime = new Map(this.candles.map((c, i) => [c.t, i]));
    if (opts.resetView) {
      this.oi = new Map();
      this.liveOiTime = null;
      for (const drawn of this.drawn) this.clearMarks(drawn);
    }
    this.candleSeries.setData(this.candles.map(candlePoint));
    this.recompute('all');
    if (opts.resetView) {
      this.applyFormats();
      this.port.resetAutoScale(this.paneCount);
      this.port.showLatestBars(this.candles.length, DEFAULT_VISIBLE_BARS);
    }
  }

  setOiHistory(points: OiPoint[]): void {
    for (const point of points) {
      if (!this.indexByTime.has(point.t) || point.t === this.liveOiTime) continue;
      this.oi.set(point.t, point.oi);
    }
    this.recompute('oi');
  }

  applyBar(bar: Candle): 'updated' | 'appended' | 'ignored' {
    const last = this.candles[this.candles.length - 1];
    let result: 'updated' | 'appended';
    if (!last || bar.t > last.t) {
      this.candles.push(bar);
      this.indexByTime.set(bar.t, this.candles.length - 1);
      // A new bar starts with the open interest of the bar before it, until the next poll arrives.
      const carried = last ? this.oi.get(last.t) : undefined;
      if (carried !== undefined && !this.oi.has(bar.t)) {
        this.oi.set(bar.t, carried);
        this.liveOiTime = bar.t;
      }
      result = 'appended';
    } else if (bar.t === last.t) {
      this.candles[this.candles.length - 1] = bar;
      result = 'updated';
    } else {
      return 'ignored';
    }
    this.candleSeries.update(candlePoint(bar));
    this.recompute('last');
    return result;
  }

  /** A live OI poll. It belongs to the bar that is open now, which is the last one. */
  applyOi(tMs: number, oi: number): void {
    const last = this.candles[this.candles.length - 1];
    if (!last || tMs / 1000 < last.t) return;
    this.oi.set(last.t, oi);
    this.liveOiTime = last.t;
    this.recompute('oi-last');
  }

  lastBar(): Candle | null {
    return this.candles[this.candles.length - 1] ?? null;
  }

  barCount(): number {
    return this.candles.length;
  }

  private indexAt(t: number | null): number {
    const found = t == null ? undefined : this.indexByTime.get(t);
    return found ?? this.candles.length - 1;
  }

  /** The bar under the crosshair (else the last bar), with its prices written for the coin. */
  ohlc(t: number | null): { bar: Candle | null; texts: [string, string, string, string]; changePct: number | null } {
    const bar = this.candles[this.indexAt(t)] ?? null;
    const format = axisFormat('price', this.coin);
    const text = (value: number | undefined) => formatValue(format, value ?? null);
    return {
      bar,
      texts: [text(bar?.o), text(bar?.h), text(bar?.l), text(bar?.c)],
      changePct: bar && bar.o !== 0 ? (bar.c / bar.o - 1) * 100 : null,
    };
  }

  /** One row per indicator instance, with its values at the crosshair bar (else the last bar). */
  legend(t: number | null): LegendRow[] {
    const index = this.indexAt(t);
    return this.instances.map((instance) => {
      const def = getIndicator(instance.defId);
      if (!def) return { instanceId: instance.id, label: instance.defId, unavailable: true, visible: instance.visible, placement: 'overlay', hasInputs: false, values: [], paneIndex: 0 };
      const drawn = this.drawn.find((d) => d.instance.id === instance.id);
      const format = axisFormat(def.format, this.coin);
      return {
        instanceId: instance.id,
        label: paramsLabel(def, instance.params),
        unavailable: false,
        visible: instance.visible,
        placement: def.placement,
        hasInputs: def.inputs.length > 0,
        values: drawn ? def.plots.map((plot) => ({ text: formatValue(format, drawn.values[plot.key]?.[index] ?? null), color: plot.color })) : [],
        paneIndex: drawn?.paneIndex ?? 0,
      };
    });
  }

  private applyFormats(): void {
    this.candleSeries.setFormat(axisFormat('price', this.coin));
    for (const drawn of this.drawn) {
      const format = axisFormat(drawn.def.format, this.coin);
      for (const series of drawn.series.values()) series.setFormat(format);
    }
  }

  /** Removes every indicator series and creates them again in order. The candle series is never touched. */
  private rebuild(): void {
    for (const drawn of this.drawn) {
      this.clearMarks(drawn);
    }
    for (const drawn of [...this.drawn].reverse()) {
      for (const fill of drawn.fills) fill.remove();
      for (const series of [...drawn.series.values()].reverse()) series.remove();
    }
    this.drawn = [];
    let nextPane = 1;
    for (const instance of this.instances) {
      const def = getIndicator(instance.defId);
      // A hidden indicator has no series, so its sub-pane closes; an unknown one cannot be drawn.
      if (!def || !instance.visible) continue;
      const paneIndex = def.placement === 'overlay' ? 0 : nextPane++;
      const format = axisFormat(def.format, this.coin);
      const series = new Map<string, SeriesPort>();
      for (const plot of def.plots) {
        const port = this.port.addSeries(plot.kind, paneIndex, { color: plot.color, width: plot.width, lastValue: def.placement === 'pane' });
        port.setFormat(format);
        series.set(plot.key, port);
      }
      const first = series.values().next().value;
      if (first) for (const guide of def.guides ?? []) this.port.addGuide(first, guide.value);
      const fills = (def.fills ?? []).flatMap((fill) => {
        const upper = series.get(fill.from);
        const lower = series.get(fill.to);
        return upper && lower ? [this.port.addFill(upper, lower, fill.color)] : [];
      });
      this.drawn.push({ instance, def, series, paneIndex, fills, values: {}, markKeys: new Map() });
    }
    this.paneCount = nextPane;
    this.port.setPaneWeights([3, ...new Array<number>(nextPane - 1).fill(1)]);
  }

  /**
   * Recomputes indicators over all bars and pushes the result to the chart: whole series ('all',
   * and 'oi' for those that use open interest) or just the last point ('last', 'oi-last'). At
   * 1,000 bars a full pass is cheap; it is to be optimised only if the switch timings say so.
   */
  private recompute(what: 'all' | 'last' | 'oi' | 'oi-last'): void {
    const oiOnly = what === 'oi' || what === 'oi-last';
    const whole = what === 'all' || what === 'oi';
    let oiSeries: (number | null)[] | null = null;
    for (const drawn of this.drawn) {
      const usesOi = drawn.def.needs?.includes('oi') ?? false;
      if (oiOnly && !usesOi) continue;
      if (usesOi && !oiSeries) oiSeries = this.candles.map((c) => this.oi.get(c.t) ?? null);
      const result = computeIndicator(drawn.def, { candles: this.candles, oi: usesOi ? oiSeries! : undefined }, drawn.instance.params);
      drawn.values = result.values;
      for (const plot of drawn.def.plots) {
        const series = drawn.series.get(plot.key);
        if (!series) continue;
        const values = result.values[plot.key] ?? [];
        const colors = result.colors?.[plot.key];
        const point = (i: number): Point => {
          const value = values[i];
          const time = this.candles[i]!.t;
          if (value == null) return { time };
          const colour = colors?.[i];
          if (!colour) return { time, value };
          const css = colour === 'up' ? UP_COLOR : colour === 'down' ? DOWN_COLOR : colour;
          return { time, value, color: plot.kind === 'histogram' && css.length === 7 ? `${css}99` : css };
        };
        if (whole || drawn.def.repaints) series.setData(this.candles.map((_, i) => point(i)));
        else if (this.candles.length > 0) series.update(point(this.candles.length - 1));
      }
      this.applyMarks(drawn, result.marks ?? []);
    }
  }

  /**
   * Sends an indicator's marks to the series they are drawn on. Marks are computed on every pass,
   * but a series is sent its marks only when their ids or values changed, which happens when a bar
   * closes or the history is replaced.
   */
  private applyMarks(drawn: Drawn, marks: Mark[]): void {
    const byTarget = new Map<SeriesPort, MarkShape[]>();
    for (const target of drawn.markKeys.keys()) byTarget.set(target, []);
    const time = (i: number) => this.candles[i]?.t;
    for (const mark of marks) {
      const target = mark.on === 'price' ? this.candleSeries : drawn.series.get(mark.on);
      const from = time(mark.from.i);
      const to = time(mark.to.i);
      if (!target || from === undefined || to === undefined) continue; // names no series of this pane
      const label = mark.label;
      const labelTime = label ? time(label.i) : undefined;
      const shape: MarkShape = {
        id: mark.id,
        from: { time: from, value: mark.from.value },
        to: { time: to, value: mark.to.value },
        color: mark.tone === 'up' ? UP_COLOR : DOWN_COLOR,
        dashed: mark.dashed === true,
        ...(label && labelTime !== undefined
          ? { label: { time: labelTime, text: label.text, ...(label.source ? { source: label.source } : {}), ...(label.kind ? { kind: label.kind } : {}) } }
          : {}),
      };
      byTarget.set(target, [...(byTarget.get(target) ?? []), shape]);
    }
    for (const [target, shapes] of byTarget) {
      const key = shapes.length === 0 ? '' : JSON.stringify(shapes);
      if (key === (drawn.markKeys.get(target) ?? '')) continue;
      drawn.markKeys.set(target, key);
      this.port.setMarks(target, drawn.instance.id, shapes);
    }
  }

  /** Removes everything an indicator drew. Used when the coin, timeframe or its parameters change. */
  private clearMarks(drawn: Drawn): void {
    for (const [series, key] of drawn.markKeys) if (key !== '') this.port.setMarks(series, drawn.instance.id, []);
    drawn.markKeys.clear();
  }
}
