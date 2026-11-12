import {
  TIMEFRAMES,
  formatCompact,
  formatCountdown,
  formatPct,
  formatPrice,
  toBinanceSymbol,
  type Candle,
  type OiPoint,
  type SymbolInfo,
  type TimeframeId,
} from '@scalphelper/shared';
import {
  CandlestickSeries,
  ColorType,
  CrosshairMode,
  HistogramSeries,
  LineSeries,
  TickMarkType,
  createChart,
  type IChartApi,
  type ISeriesApi,
  type Time,
  type UTCTimestamp,
} from 'lightweight-charts';
import { useEffect, useRef, useState } from 'react';
import { api } from '../lib/api';
import { barTimeFor, candleCloseMs, emaPoints, mergeBar } from '../lib/chartData';
import { chartFeed } from '../lib/chartFeed';

interface Props {
  symbolId: string;
  tf: TimeframeId;
  symbol: SymbolInfo | undefined;
  /** Changes when a reconnect means live data may have been missed. */
  epoch: number;
  onTimeframe: (tf: TimeframeId) => void;
}

const UP = '#2fbf8f';
const DOWN = '#ef5d6b';
const EMA_COLOR = '#e0a82e';
const OI_COLOR = '#6aa9ff';
const EMA_PERIOD = 50;

const time = (t: number) => t as UTCTimestamp;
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

const formatCoins = (value: number | null) =>
  value == null ? '–' : value.toLocaleString('en-US', { maximumFractionDigits: value >= 1000 ? 0 : 3 });

interface Legend {
  bar: Candle | null;
  ema: number | null;
  oi: number | null;
}

export function Chart({ symbolId, tf, symbol, epoch, onTimeframe }: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const countdownRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const seriesRef = useRef<{
    candles: ISeriesApi<'Candlestick'>;
    ema: ISeriesApi<'Line'>;
    volume: ISeriesApi<'Histogram'>;
    oi: ISeriesApi<'Line'>;
  } | null>(null);
  const dataRef = useRef<{ candles: Candle[]; ema: Map<number, number>; oi: Map<number, number>; ready: boolean }>({
    candles: [],
    ema: new Map(),
    oi: new Map(),
    ready: false,
  });
  const hoverRef = useRef<number | null>(null);
  const tfRef = useRef(tf);
  tfRef.current = tf;

  const [legend, setLegend] = useState<Legend>({ bar: null, ema: null, oi: null });
  const [state, setState] = useState<{ status: 'loading' | 'ready' | 'error'; message?: string }>({ status: 'loading' });
  const [retry, setRetry] = useState(0);

  const decimals = symbol?.priceDecimals ?? 2;

  const refreshLegend = () => {
    const data = dataRef.current;
    const last = data.candles[data.candles.length - 1] ?? null;
    const hovered = hoverRef.current == null ? null : (data.candles.find((c) => c.t === hoverRef.current) ?? null);
    const bar = hovered ?? last;
    setLegend({ bar, ema: bar ? (data.ema.get(bar.t) ?? null) : null, oi: bar ? (data.oi.get(bar.t) ?? null) : null });
  };

  const placeCountdown = () => {
    const el = countdownRef.current;
    const series = seriesRef.current;
    const last = dataRef.current.candles[dataRef.current.candles.length - 1];
    if (!el) return;
    const y = series && last && dataRef.current.ready ? series.candles.priceToCoordinate(last.c) : null;
    if (y == null || !last) {
      el.style.display = 'none';
      return;
    }
    el.style.display = 'block';
    el.style.top = `${y + 11}px`;
    el.textContent = formatCountdown(candleCloseMs(last.t, tfRef.current) - Date.now());
  };

  // Create the chart once.
  useEffect(() => {
    const container = containerRef.current!;
    const chart = createChart(container, {
      autoSize: true,
      layout: { background: { type: ColorType.Solid, color: '#0c0f14' }, textColor: '#7c8798', panes: { separatorColor: '#222a36', separatorHoverColor: '#2c3646' } },
      grid: { vertLines: { color: '#161c26' }, horzLines: { color: '#161c26' } },
      crosshair: { mode: CrosshairMode.Normal },
      rightPriceScale: { borderColor: '#222a36', minimumWidth: 76 },
      timeScale: { borderColor: '#222a36', timeVisible: true, secondsVisible: false, rightOffset: 6, tickMarkFormatter: localTick },
      localization: { timeFormatter: localCrosshair },
    });
    const candles = chart.addSeries(CandlestickSeries, { upColor: UP, downColor: DOWN, borderUpColor: UP, borderDownColor: DOWN, wickUpColor: UP, wickDownColor: DOWN }, 0);
    const emaSeries = chart.addSeries(LineSeries, { color: EMA_COLOR, lineWidth: 1, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false }, 0);
    const volume = chart.addSeries(HistogramSeries, { priceFormat: { type: 'volume' }, priceLineVisible: false, lastValueVisible: false }, 1);
    const oi = chart.addSeries(LineSeries, { color: OI_COLOR, lineWidth: 2, priceFormat: { type: 'volume' }, priceLineVisible: false }, 2);
    const panes = chart.panes();
    panes[0]?.setStretchFactor(0.62);
    panes[1]?.setStretchFactor(0.14);
    panes[2]?.setStretchFactor(0.24);

    chart.subscribeCrosshairMove((param) => {
      hoverRef.current = typeof param.time === 'number' ? param.time : null;
      refreshLegend();
    });
    chart.timeScale().subscribeVisibleLogicalRangeChange(placeCountdown);

    chartRef.current = chart;
    seriesRef.current = { candles, ema: emaSeries, volume, oi };
    const timer = setInterval(placeCountdown, 1000);
    return () => {
      clearInterval(timer);
      chart.remove();
      chartRef.current = null;
      seriesRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Prices are shown with the symbol's own tick size.
  useEffect(() => {
    const format = { type: 'price' as const, precision: decimals, minMove: 1 / 10 ** decimals };
    seriesRef.current?.candles.applyOptions({ priceFormat: format });
    seriesRef.current?.ema.applyOptions({ priceFormat: format });
  }, [decimals]);

  // Load history whenever the symbol or timeframe changes, or after a reconnect.
  useEffect(() => {
    const series = seriesRef.current;
    if (!series) return;
    const controller = new AbortController();
    const data = dataRef.current;
    data.ready = false;
    setState({ status: 'loading' });
    const query = `symbol=${encodeURIComponent(symbolId)}&interval=${tf}`;

    (async () => {
      const candles = await api<Candle[]>(`/api/v1/candles?${query}`, controller.signal);
      if (controller.signal.aborted) return;
      data.candles = candles;
      const emaData = emaPoints(candles, EMA_PERIOD);
      data.ema = new Map(emaData.map((p) => [p.time, p.value]));
      data.oi = new Map();
      series.candles.setData(candles.map((c) => ({ time: time(c.t), open: c.o, high: c.h, low: c.l, close: c.c })));
      series.ema.setData(emaData.map((p) => ({ time: time(p.time), value: p.value })));
      series.volume.setData(candles.map((c) => ({ time: time(c.t), value: c.v, color: c.c >= c.o ? `${UP}99` : `${DOWN}99` })));
      series.oi.setData([]);
      data.ready = true;
      chartRef.current?.timeScale().scrollToRealTime();
      setState({ status: 'ready' });
      refreshLegend();
      placeCountdown();

      // OI history is extra: the price chart stays usable if it fails.
      try {
        const oi = await api<OiPoint[]>(`/api/v1/oi-history?${query}`, controller.signal);
        if (controller.signal.aborted) return;
        const known = new Set(data.candles.map((c) => c.t));
        const points = oi.filter((p) => known.has(p.t));
        for (const p of points) if (!data.oi.has(p.t)) data.oi.set(p.t, p.oi);
        const merged = [...data.oi.entries()].sort((a, b) => a[0] - b[0]);
        series.oi.setData(merged.map(([t, value]) => ({ time: time(t), value })));
        refreshLegend();
      } catch {
        // The live 5-second poll still draws OI from now on.
      }
    })().catch((err: unknown) => {
      if (controller.signal.aborted) return;
      setState({ status: 'error', message: err instanceof Error ? err.message : 'Unknown error' });
    });

    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [symbolId, tf, epoch, retry]);

  // A failed load retries on its own (the backend may still be starting, or Binance may be briefly
  // unreachable), so the chart never stays on the error until someone clicks.
  useEffect(() => {
    if (state.status !== 'error') return;
    const timer = setTimeout(() => setRetry((n) => n + 1), 3000);
    return () => clearTimeout(timer);
  }, [state]);

  // Live updates.
  useEffect(() => {
    return chartFeed.subscribe((message) => {
      const series = seriesRef.current;
      const data = dataRef.current;
      if (!series || !data.ready || message.symbol !== symbolId) return;
      if (message.type === 'kline') {
        if (message.interval !== tf) return;
        const bar = message.bar;
        const merged = mergeBar(data.candles, bar);
        if (merged === 'ignored') return;
        series.candles.update({ time: time(bar.t), open: bar.o, high: bar.h, low: bar.l, close: bar.c });
        series.volume.update({ time: time(bar.t), value: bar.v, color: bar.c >= bar.o ? `${UP}99` : `${DOWN}99` });
        const lastEma = emaPoints(data.candles.slice(-EMA_PERIOD * 6), EMA_PERIOD).at(-1);
        if (lastEma) {
          data.ema.set(lastEma.time, lastEma.value);
          series.ema.update({ time: time(lastEma.time), value: lastEma.value });
        }
        // A new bar starts with the open interest of the bar before it, until the next poll arrives.
        const previous = merged === 'appended' ? data.candles[data.candles.length - 2] : undefined;
        const lastOi = previous && !data.oi.has(bar.t) ? data.oi.get(previous.t) : undefined;
        if (lastOi !== undefined) {
          data.oi.set(bar.t, lastOi);
          series.oi.update({ time: time(bar.t), value: lastOi });
        }
      } else {
        const t = barTimeFor(data.candles, message.t);
        const last = data.candles[data.candles.length - 1];
        if (t == null || !last || t !== last.t) return;
        data.oi.set(t, message.oi);
        series.oi.update({ time: time(t), value: message.oi });
      }
      refreshLegend();
      placeCountdown();
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [symbolId, tf]);

  const bar = legend.bar;
  const change = bar && bar.o !== 0 ? (bar.c / bar.o - 1) * 100 : null;
  const tone = change == null || change === 0 ? '' : change > 0 ? 'up' : 'down';

  return (
    <section className="chart" aria-label={`${toBinanceSymbol(symbolId)} chart`}>
      <header className="chart-toolbar">
        <h1 className="chart-symbol">
          {symbol ? `${symbol.base}/${symbol.quote}` : toBinanceSymbol(symbolId)}
          <span className="tag">PERP</span>
          <span className="muted">Binance</span>
        </h1>
        <div className="tf-group" role="group" aria-label="Timeframe">
          {TIMEFRAMES.map((t) => (
            <button key={t.id} type="button" className={t.id === tf ? 'active' : ''} aria-pressed={t.id === tf} onClick={() => onTimeframe(t.id)}>
              {t.label}
            </button>
          ))}
        </div>
      </header>
      <div className="chart-legend">
        <span>
          O <b className={tone}>{formatPrice(bar?.o ?? null, decimals)}</b>
        </span>
        <span>
          H <b className={tone}>{formatPrice(bar?.h ?? null, decimals)}</b>
        </span>
        <span>
          L <b className={tone}>{formatPrice(bar?.l ?? null, decimals)}</b>
        </span>
        <span>
          C <b className={tone}>{formatPrice(bar?.c ?? null, decimals)}</b>
        </span>
        <span className={tone}>{formatPct(change)}</span>
        <span>
          Vol <b>{formatCompact(bar?.v ?? null)}</b>
        </span>
        <span>
          <i className="swatch" style={{ background: EMA_COLOR }} /> EMA {EMA_PERIOD} <b>{formatPrice(legend.ema, decimals)}</b>
        </span>
        <span>
          <i className="swatch" style={{ background: OI_COLOR }} /> OI{' '}
          <b>
            {formatCoins(legend.oi)} {legend.oi != null && symbol ? symbol.base : ''}
          </b>
        </span>
      </div>
      <div className="chart-body">
        <div ref={containerRef} className="chart-canvas" />
        <div ref={countdownRef} className="candle-countdown" aria-label="Time to candle close" />
        {state.status === 'loading' && <div className="chart-overlay">Loading chart…</div>}
        {state.status === 'error' && (
          <div className="chart-overlay" role="alert">
            <p>Could not load chart data: {state.message}. Retrying…</p>
            <button type="button" onClick={() => setRetry((n) => n + 1)}>
              Try again
            </button>
          </div>
        )}
      </div>
    </section>
  );
}
