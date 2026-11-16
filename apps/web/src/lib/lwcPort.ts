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
  type ISeriesApi,
  type ISeriesPrimitive,
  type PriceFormat,
  type SeriesType,
  type Time,
  type UTCTimestamp,
} from 'lightweight-charts';
import { DOWN_COLOR, UP_COLOR, type ChartPort, type Point, type SeriesPort } from './paneEngine';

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
    setMarks() {
      // Drawn in Task 6.
    },
  };

  return {
    port,
    chart,
    /** Vertical position of a price on the price pane, for the candle-close countdown. */
    priceToY: (price: number): number | null => candles?.api.priceToCoordinate(price) ?? null,
    /** Shows the crosshair on a bar from outside (crosshair sync), or clears it. */
    setCrosshair(tSec: number | null, price: number | null): void {
      if (tSec == null || price == null || !candles) chart.clearCrosshairPosition();
      else chart.setCrosshairPosition(price, tSec as UTCTimestamp, candles.api);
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
