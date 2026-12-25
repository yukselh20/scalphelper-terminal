import { formatValue, type AxisFormat } from '@scalphelper/shared';
import {
  CandlestickSeries,
  ColorType,
  CrosshairMode,
  HistogramSeries,
  LineSeries,
  LineStyle,
  TickMarkType,
  createChart,
  type IChartApi,
  type IPriceLine,
  type ISeriesApi,
  type ISeriesPrimitive,
  type PriceFormat,
  type SeriesType,
  type Time,
  type UTCTimestamp,
} from 'lightweight-charts';
import type { AlertLine } from './alertLines';
import { DOWN_COLOR, UP_COLOR, type ChartPort, type MarkShape, type Point, type SeriesPort } from './paneEngine';

// The only file that touches lightweight-charts. Everything about what is drawn is decided in
// paneEngine and tested there; this maps those decisions onto the library.

const pad = (n: number) => String(n).padStart(2, '0');

/** The chart library works in UTC; these show the user's local time instead. */
function localTick(t: Time, type: TickMarkType): string {
  const d = new Date((t as number) * 1000);
  switch (type) {
    case TickMarkType.Year:
      return String(d.getFullYear());
    case TickMarkType.Month:
      return d.toLocaleString('en-US', { month: 'short' });
    case TickMarkType.DayOfMonth:
      return String(d.getDate());
    case TickMarkType.TimeWithSeconds:
      return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
    default:
      return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }
}
function localCrosshair(t: Time): string {
  const d = new Date((t as number) * 1000);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** Same function as the legend for every series, prices too, so the axis and the legend always agree. */
export function toPriceFormat(format: AxisFormat): PriceFormat {
  const minMove = format.type === 'price' ? format.minMove : format.type === 'volume' ? 1 / 10 ** format.precision : 0.01;
  return { type: 'custom', minMove, formatter: (value: number) => formatValue(format, value) };
}

const toLwc = (p: Point): any => {
  const time = p.time as UTCTimestamp;
  if (p.open !== undefined) return { time, open: p.open, high: p.high, low: p.low, close: p.close };
  if (p.value === undefined) return { time };
  return p.color ? { time, value: p.value, color: p.color } : { time, value: p.value };
};

class LwcSeries implements SeriesPort {
  /** Kept for the band fill, which draws between two series. */
  points: Point[] = [];
  /** Created on the first `setMarks` for this series. */
  marks: MarksPrimitive | null = null;
  /** Price alert lines, by rule id, with what they were drawn from. */
  alertLines = new Map<string, { line: AlertLine; api: IPriceLine }>();
  constructor(
    private readonly chart: IChartApi,
    readonly api: ISeriesApi<SeriesType>,
  ) {}
  setData(points: Point[]): void {
    this.points = points;
    this.api.setData(points.map(toLwc));
  }
  update(point: Point): void {
    const last = this.points[this.points.length - 1];
    if (last && last.time === point.time) this.points[this.points.length - 1] = point;
    else this.points.push(point);
    this.api.update(toLwc(point));
  }
  setFormat(format: AxisFormat): void {
    this.api.applyOptions({ priceFormat: toPriceFormat(format) });
  }
  remove(): void {
    this.chart.removeSeries(this.api);
  }
}

/**
 * Shows the crosshair of a synced pane on its candle series at bar `tSec`, or clears it. The
 * library throws ("Value is null") when the pane's price scale has nothing visible to measure from,
 * so the crosshair is only placed when the series has a bar at that time and can place the price.
 */
export function syncCrosshair(
  chart: Pick<IChartApi, 'setCrosshairPosition' | 'clearCrosshairPosition'>,
  candles: { api: { priceToCoordinate(price: number): number | null }; points: Point[] } | null,
  tSec: number | null,
  price: number | null,
): void {
  const placeable = tSec != null && price != null && candles !== null && hasBarAt(candles.points, tSec) && candles.api.priceToCoordinate(price) !== null;
  if (placeable) chart.setCrosshairPosition(price, tSec as UTCTimestamp, candles.api as ISeriesApi<SeriesType>);
  else chart.clearCrosshairPosition();
}

/** Points are in time order. */
function hasBarAt(points: Point[], t: number): boolean {
  let lo = 0;
  let hi = points.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const time = points[mid]!.time;
    if (time === t) return true;
    if (time < t) lo = mid + 1;
    else hi = mid - 1;
  }
  return false;
}

/** Shades the area between two line series (Bollinger Bands, regression channel). */
class BandFill implements ISeriesPrimitive<Time> {
  constructor(
    private readonly chart: IChartApi,
    private readonly upper: LwcSeries,
    private readonly lower: LwcSeries,
    private readonly color: string,
  ) {}
  paneViews() {
    return [
      {
        zOrder: () => 'bottom' as const,
        renderer: () => ({
          draw: (target: any) => {
            target.useMediaCoordinateSpace(({ context, mediaSize }: { context: CanvasRenderingContext2D; mediaSize: { width: number } }) => {
              const timeScale = this.chart.timeScale();
              const top: [number, number][] = [];
              const bottom: [number, number][] = [];
              const count = Math.min(this.upper.points.length, this.lower.points.length);
              for (let i = 0; i < count; i++) {
                const u = this.upper.points[i]!;
                const l = this.lower.points[i]!;
                if (u.value === undefined || l.value === undefined) continue;
                const x = timeScale.timeToCoordinate(u.time as UTCTimestamp);
                if (x === null || x < -50 || x > mediaSize.width + 50) continue;
                const yu = this.upper.api.priceToCoordinate(u.value);
                const yl = this.lower.api.priceToCoordinate(l.value);
                if (yu === null || yl === null) continue;
                top.push([x, yu]);
                bottom.push([x, yl]);
              }
              if (top.length < 2) return;
              context.beginPath();
              context.moveTo(top[0]![0], top[0]![1]);
              for (const [x, y] of top) context.lineTo(x, y);
              for (let i = bottom.length - 1; i >= 0; i--) context.lineTo(bottom[i]![0], bottom[i]![1]);
              context.closePath();
              context.fillStyle = this.color;
              context.fill();
            });
          },
        }),
      },
    ];
  }
}

/**
 * Which marks to create or replace and which to delete. A mark is left as it is only when both its
 * id and its values are unchanged: an id names two bar times, not a coin or an oscillator value.
 */
export function markDiff(previous: MarkShape[], next: MarkShape[]): { add: MarkShape[]; remove: string[] } {
  const before = new Map(previous.map((m) => [m.id, JSON.stringify(m)]));
  const after = new Set(next.map((m) => m.id));
  return {
    add: next.filter((m) => before.get(m.id) !== JSON.stringify(m)),
    remove: previous.filter((m) => !after.has(m.id)).map((m) => m.id),
  };
}

/** Which alert lines to create, move or relabel, and remove. */
export function priceLineDiff(previous: AlertLine[], next: AlertLine[]): { add: AlertLine[]; change: AlertLine[]; remove: string[] } {
  const before = new Map(previous.map((l) => [l.id, l]));
  const after = new Set(next.map((l) => l.id));
  return {
    add: next.filter((l) => !before.has(l.id)),
    change: next.filter((l) => {
      const was = before.get(l.id);
      return was !== undefined && (was.price !== l.price || was.label !== l.label);
    }),
    remove: previous.filter((l) => !after.has(l.id)).map((l) => l.id),
  };
}

const ALERT_LINE_COLOR = '#e0a82e';
const STOP_LINE_COLOR = '#c678dd';

const MARK_FONT = '11px system-ui, sans-serif';
/** Height of a label line in MARK_FONT, px: how far a label is kept from the pane's top and bottom. */
const LABEL_LINE = 13;
/** Gap between a mark's end point and its label, px. */
const LABEL_GAP = 6;

export interface LabelAt {
  /** Bar time of the label: labels on the same bar and side are merged. */
  time: number;
  x: number;
  /** The mark's end point, px from the pane top. */
  y: number;
  /** Bullish labels sit below their point, bearish ones above. */
  below: boolean;
  color: string;
  text: string;
  source?: string;
  kind?: string;
}

export interface PlacedLabel {
  x: number;
  /** Text top when `below`, text bottom otherwise. */
  y: number;
  below: boolean;
  color: string;
  text: string;
}

/**
 * Where divergence labels are written. Labels on the same bar and side (RSI and Stoch RSI marks
 * confirmed together) become one, "RSI+Stoch Bear", at the outermost of their points; each is kept
 * a line's height inside the pane so it is not cut off at the pane's top or bottom.
 */
export function placeLabels(labels: LabelAt[], paneHeight: number, lineHeight = LABEL_LINE): PlacedLabel[] {
  const groups = new Map<string, LabelAt[]>();
  for (const label of labels) {
    const key = `${label.time}|${label.below}`;
    groups.set(key, [...(groups.get(key) ?? []), label]);
  }
  return [...groups.values()].map((group) => {
    const first = group[0]!;
    const y = first.below ? Math.max(...group.map((l) => l.y)) + LABEL_GAP : Math.min(...group.map((l) => l.y)) - LABEL_GAP;
    return {
      x: first.x,
      y: first.below ? Math.min(y, paneHeight - lineHeight) : Math.max(y, lineHeight),
      below: first.below,
      color: first.color,
      text: group.length === 1 ? first.text : mergedText(group),
    };
  });
}

/** "RSI+Stoch Bear"; kinds that differ are listed apart: "RSI Bear · Stoch H Bear". */
function mergedText(group: LabelAt[]): string {
  const byKind = new Map<string, string[]>();
  for (const label of group) {
    const kind = label.kind ?? label.text;
    const sources = byKind.get(kind) ?? [];
    if (label.source && !sources.includes(label.source)) sources.push(label.source);
    byKind.set(kind, sources);
  }
  return [...byKind].map(([kind, sources]) => (sources.length > 0 ? `${sources.join('+')} ${kind}` : kind)).join(' · ');
}

/**
 * Divergence lines on one series. A primitive, not extra series: it takes no part in auto-scale,
 * has no last-value label, price line or crosshair marker, and goes when its series is removed.
 */
class MarksPrimitive implements ISeriesPrimitive<Time> {
  /** Marks per owner (indicator instance), by id. */
  readonly owners = new Map<string, Map<string, MarkShape>>();
  private requestUpdate: (() => void) | null = null;
  constructor(
    private readonly chart: IChartApi,
    private readonly series: LwcSeries,
  ) {}
  attached({ requestUpdate }: { requestUpdate: () => void }) {
    this.requestUpdate = requestUpdate;
  }
  detached() {
    this.requestUpdate = null;
  }
  set(owner: string, marks: MarkShape[]): void {
    const current = this.owners.get(owner) ?? new Map<string, MarkShape>();
    const { add, remove } = markDiff([...current.values()], marks);
    if (add.length === 0 && remove.length === 0) return;
    for (const id of remove) current.delete(id);
    for (const mark of add) current.set(mark.id, mark);
    if (current.size === 0) this.owners.delete(owner);
    else this.owners.set(owner, current);
    this.requestUpdate?.();
  }
  paneViews() {
    return [
      {
        zOrder: () => 'top' as const,
        renderer: () => ({
          draw: (target: any) => {
            target.useMediaCoordinateSpace(({ context, mediaSize }: { context: CanvasRenderingContext2D; mediaSize: { height: number } }) => {
              const timeScale = this.chart.timeScale();
              const api = this.series.api;
              const labels: LabelAt[] = [];
              const x = (t: number) => timeScale.timeToCoordinate(t as UTCTimestamp);
              context.save();
              context.lineWidth = 1;
              context.font = MARK_FONT;
              context.textAlign = 'center';
              for (const marks of this.owners.values()) {
                for (const mark of marks.values()) {
                  const x1 = x(mark.from.time);
                  const x2 = x(mark.to.time);
                  const y1 = api.priceToCoordinate(mark.from.value);
                  const y2 = api.priceToCoordinate(mark.to.value);
                  if (x1 === null || x2 === null || y1 === null || y2 === null) continue;
                  context.strokeStyle = mark.color;
                  context.setLineDash(mark.dashed ? [4, 3] : []);
                  context.beginPath();
                  context.moveTo(x1, y1);
                  context.lineTo(x2, y2);
                  context.stroke();
                  if (!mark.label) continue;
                  const lx = x(mark.label.time);
                  if (lx === null) continue;
                  const { time, text, source, kind } = mark.label;
                  labels.push({ time, x: lx, y: y2, below: mark.color === UP_COLOR, color: mark.color, text, ...(source ? { source } : {}), ...(kind ? { kind } : {}) });
                }
              }
              for (const label of placeLabels(labels, mediaSize.height)) {
                context.fillStyle = label.color;
                context.textBaseline = label.below ? 'top' : 'bottom';
                context.fillText(label.text, label.x, label.y);
              }
              context.restore();
            });
          },
        }),
      },
    ];
  }
}

/** Height of the line between two panes. */
const PANE_SEPARATOR_PX = 1;

/** Bars of empty space kept to the right of the last bar. */
const RIGHT_OFFSET = 6;

export function createLwcPort(container: HTMLElement) {
  const chart = createChart(container, {
    autoSize: true,
    // The licence's link to tradingview.com is given in the status bar instead (THIRD-PARTY-NOTICES.md).
    layout: { attributionLogo: false, background: { type: ColorType.Solid, color: '#0c0f14' }, textColor: '#7c8798', fontSize: 11, panes: { separatorColor: '#222a36', separatorHoverColor: '#2c3646' } },
    grid: { vertLines: { color: '#161c26' }, horzLines: { color: '#161c26' } },
    crosshair: { mode: CrosshairMode.Normal },
    rightPriceScale: { borderColor: '#222a36', minimumWidth: 64 },
    timeScale: { borderColor: '#222a36', timeVisible: true, secondsVisible: false, rightOffset: RIGHT_OFFSET, tickMarkFormatter: localTick },
    localization: { timeFormatter: localCrosshair },
  });
  let candles: LwcSeries | null = null;

  // Legend placement: tell the pane when the container or any chart pane changed size or count.
  const layoutListeners: (() => void)[] = [];
  let layoutFrame = 0;
  const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => layoutChanged());
  const observed = new Set<Element>();
  /** Pane elements can appear a frame after their pane: each new one is watched once. */
  const observePanes = () => {
    if (!observer) return;
    const current = new Set<Element>([container]);
    for (const pane of chart.panes()) {
      const el = pane.getHTMLElement();
      if (el) current.add(el);
    }
    for (const el of observed) {
      if (!current.has(el)) {
        observer.unobserve(el);
        observed.delete(el);
      }
    }
    for (const el of current) {
      if (!observed.has(el)) {
        observer.observe(el);
        observed.add(el);
      }
    }
  };
  const layoutChanged = () => {
    if (layoutFrame) return;
    layoutFrame = requestAnimationFrame(() => {
      layoutFrame = 0;
      observePanes();
      for (const listener of layoutListeners) listener();
    });
  };
  observePanes();

  const port: ChartPort = {
    addSeries(kind, paneIndex, style) {
      if (kind === 'candles') {
        const api = chart.addSeries(CandlestickSeries, { upColor: UP_COLOR, downColor: DOWN_COLOR, borderUpColor: UP_COLOR, borderDownColor: DOWN_COLOR, wickUpColor: UP_COLOR, wickDownColor: DOWN_COLOR }, paneIndex);
        candles = new LwcSeries(chart, api);
        return candles;
      }
      if (kind === 'histogram') {
        const api = chart.addSeries(HistogramSeries, { color: style.color, priceLineVisible: false, lastValueVisible: false }, paneIndex);
        // Bars stand on the floor of their pane.
        api.priceScale().applyOptions({ scaleMargins: { top: 0.15, bottom: 0 } });
        return new LwcSeries(chart, api);
      }
      const api = chart.addSeries(
        LineSeries,
        { color: style.color, lineWidth: (style.width ?? 1) as 1 | 2 | 3 | 4, priceLineVisible: false, lastValueVisible: style.lastValue ?? false, crosshairMarkerVisible: false },
        paneIndex,
      );
      return new LwcSeries(chart, api);
    },
    addFill(upper, lower, color) {
      const u = upper as LwcSeries;
      const primitive = new BandFill(chart, u, lower as LwcSeries, color);
      u.api.attachPrimitive(primitive);
      return {
        remove: () => {
          try {
            u.api.detachPrimitive(primitive);
          } catch {
            // The series is already gone, and its primitives with it.
          }
        },
      };
    },
    addGuide(series, value) {
      (series as LwcSeries).api.createPriceLine({ price: value, color: '#3a4352', lineWidth: 1, lineStyle: LineStyle.Dashed, axisLabelVisible: false });
    },
    setPaneWeights(weights) {
      chart.panes().forEach((pane, i) => pane.setStretchFactor(weights[i] ?? 1));
      // Sub-panes were added or removed: watch the new set, and lay the legend out again.
      layoutChanged();
    },
    resetAutoScale(paneCount) {
      for (let i = 0; i < Math.min(paneCount, chart.panes().length); i++) chart.priceScale('right', i).applyOptions({ autoScale: true });
    },
    showLatestBars(total, count) {
      chart.timeScale().setVisibleLogicalRange({ from: total - count, to: total - 1 + RIGHT_OFFSET });
    },
    setMarks(series, owner, marks) {
      const s = series as LwcSeries;
      if (!s.marks) {
        if (marks.length === 0) return;
        s.marks = new MarksPrimitive(chart, s);
        s.api.attachPrimitive(s.marks);
      }
      s.marks.set(owner, marks);
    },
    setAlertLines(series, lines) {
      const s = series as LwcSeries;
      const { add, change, remove } = priceLineDiff([...s.alertLines.values()].map((d) => d.line), lines);
      for (const id of remove) {
        const drawn = s.alertLines.get(id);
        if (drawn) s.api.removePriceLine(drawn.api);
        s.alertLines.delete(id);
      }
      for (const line of change) {
        const drawn = s.alertLines.get(line.id)!;
        drawn.api.applyOptions({ price: line.price, title: line.label });
        drawn.line = line;
      }
      for (const line of add) {
        const look = line.kind === 'stop' ? { color: STOP_LINE_COLOR, lineStyle: LineStyle.Solid } : { color: ALERT_LINE_COLOR, lineStyle: LineStyle.Dashed };
        const api = s.api.createPriceLine({ price: line.price, ...look, lineWidth: 1, axisLabelVisible: true, title: line.label });
        s.alertLines.set(line.id, { line, api });
      }
    },
    priceAt: (y) => candles?.api.coordinateToPrice(y) ?? null,
    yOf: (price) => candles?.api.priceToCoordinate(price) ?? null,
  };

  return {
    port,
    chart,
    /** Vertical position of a price on the price pane, for the candle-close countdown. */
    priceToY: (price: number): number | null => candles?.api.priceToCoordinate(price) ?? null,
    /** Shows the crosshair on a bar from outside (crosshair sync), or clears it. */
    setCrosshair(tSec: number | null, price: number | null): void {
      syncCrosshair(chart, candles, tSec, price);
    },
    /** Calls back with the hovered bar time while the pointer is over this chart, and null when it leaves. */
    onPointerMove(listener: (tSec: number | null) => void): void {
      chart.subscribeCrosshairMove((param) => {
        // Moves we caused ourselves through setCrosshair carry no pointer event: do not echo them.
        if (!param.sourceEvent && param.time !== undefined) return;
        listener(typeof param.time === 'number' ? param.time : null);
      });
    },
    onViewChange(listener: () => void): void {
      chart.timeScale().subscribeVisibleLogicalRangeChange(listener);
    },
    /** Each pane's top and height, px from the top of the chart container. */
    paneBoxes(): { top: number; height: number }[] {
      const origin = container.getBoundingClientRect().top;
      let next = 0;
      return chart.panes().map((pane, i) => {
        const el = pane.getHTMLElement();
        if (el) {
          const rect = el.getBoundingClientRect();
          next = rect.bottom - origin + PANE_SEPARATOR_PX;
          return { top: rect.top - origin, height: rect.height };
        }
        const height = chart.paneSize(i).height;
        const box = { top: next, height };
        next += height + PANE_SEPARATOR_PX;
        return box;
      });
    },
    /** Width of the right price scale, px. */
    axisWidth(): number {
      return chart.priceScale('right').width();
    },
    /** The container or any pane was resized, or the number of panes changed. */
    onLayout(listener: () => void): void {
      layoutListeners.push(listener);
    },
    dispose(): void {
      observer?.disconnect();
      cancelAnimationFrame(layoutFrame);
      layoutListeners.length = 0;
      chart.remove();
    },
  };
}

export type LwcPort = ReturnType<typeof createLwcPort>;
