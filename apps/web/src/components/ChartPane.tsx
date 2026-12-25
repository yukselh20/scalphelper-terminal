import {
  FALLBACK_COIN_FORMAT,
  TIMEFRAMES,
  formatCompact,
  formatCountdown,
  formatPct,
  getIndicator,
  listIndicators,
  timeframeLabel,
  toBinanceSymbol,
  type IndicatorInstance,
  type SymbolInfo,
  type TimeframeId,
} from '@scalphelper/shared';
import { useEffect, useRef, useState } from 'react';
import { useStore } from 'zustand';
import { alertsActions } from '../alertsPage';
import { moveStop, openTradeForm } from '../journalPage';
import { createAlertGestures, type AlertGestures, type AlertMenuItem } from '../lib/alertLines';
import { apiTimed } from '../lib/api';
import { candleCloseMs } from '../lib/chartData';
import { chartFeed } from '../lib/chartFeed';
import type { CrosshairHub } from '../lib/crosshair';
import { tradeItemAt, type TradeMenuItem } from '../lib/journalMenu';
import { createLwcPort, type LwcPort } from '../lib/lwcPort';
import { createPaneData, type PaneData, type PaneState } from '../lib/paneData';
import { PaneEngine, type LegendRow } from '../lib/paneEngine';
import { createStopDrag } from '../lib/stopLines';
import { switchTiming } from '../lib/switchTiming';
import { alertsStore, useAlertsStore } from '../stores/alertsStore';
import { journalStore } from '../stores/journalStore';
import { useStatusStore } from '../stores/statusStore';
import { tabsStore } from '../stores/tabsStore';
import { useWatchlistStore } from '../stores/watchlistStore';
import { IndicatorSettings } from './IndicatorSettings';
import { Legend } from './Legend';
import { Menu } from './Menu';
import { SymbolSearch } from './SymbolSearch';

interface Props {
  paneId: string;
  symbolId: string;
  tf: TimeframeId;
  indicators: IndicatorInstance[];
  /** False for the only pane of a tab. */
  canRemove: boolean;
  /** Changes when a reconnect means live data may have been missed. */
  epoch: number;
  crosshair: CrosshairHub;
  /** 'reference': a reference panel's pane, whose requests the server serves after the active coin's. */
  lane?: 'active' | 'reference';
  /** When set, the symbol in the header opens a symbol search (the reference panel). */
  onPickSymbol?: (symbolId: string) => void;
}

interface Readout {
  texts: [string, string, string, string];
  changePct: number | null;
  volume: number | null;
  rows: LegendRow[];
}

const EMPTY: Readout = { texts: ['–', '–', '–', '–'], changePct: null, volume: null, rows: [] };
const coinFormat = (info: SymbolInfo | undefined) => (info ? { priceDecimals: info.priceDecimals, qtyDecimals: info.qtyDecimals } : FALLBACK_COIN_FORMAT);

/** One chart of a coin tab: a timeframe of the tab's coin with its indicators. */
export function ChartPane({ paneId, symbolId, tf, indicators, canRemove, epoch, crosshair, lane = 'active', onPickSymbol }: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const countdownRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<{ lwc: LwcPort; engine: PaneEngine; data: PaneData; gestures: AlertGestures } | null>(null);
  const hoverRef = useRef<number | null>(null);
  const tfRef = useRef(tf);
  tfRef.current = tf;
  const frameRef = useRef(0);

  const [state, setState] = useState<PaneState>({ status: 'loading', shown: null });
  const [readout, setReadout] = useState<Readout>(EMPTY);
  const [settingsFor, setSettingsFor] = useState<string | null>(null);
  const [searching, setSearching] = useState(false);
  const [layout, setLayout] = useState<{ boxes: { top: number; height: number }[]; axisWidth: number }>({ boxes: [], axisWidth: 64 });
  const [alertMenu, setAlertMenu] = useState<{ x: number; y: number; item: AlertMenuItem | null; trade: (TradeMenuItem & { symbol: string }) | null } | null>(null);
  const alertRules = useAlertsStore((s) => s.rules);
  const trades = useStore(journalStore, (s) => s.trades);

  const symbolsLoaded = useWatchlistStore((s) => Object.keys(s.symbols).length > 0);
  const symbol = useWatchlistStore((s) => s.symbols[symbolId]);
  const shownSymbol = useWatchlistStore((s) => (state.shown ? s.symbols[state.shown.symbolId] : undefined));
  const listed = !symbolsLoaded || symbol !== undefined;

  const placeCountdown = () => {
    const el = countdownRef.current;
    const chart = chartRef.current;
    if (!el || !chart) return;
    const last = chart.engine.lastBar();
    const y = last ? chart.lwc.priceToY(last.c) : null;
    if (y == null || !last) {
      el.style.display = 'none';
      return;
    }
    el.style.display = 'block';
    el.style.top = `${y + 10}px`;
    el.textContent = formatCountdown(candleCloseMs(last.t, tfRef.current) - Date.now());
  };

  /** Brings the legend up to date, at most once per frame however many live messages arrive. */
  const refresh = () => {
    if (frameRef.current) return;
    frameRef.current = requestAnimationFrame(() => {
      frameRef.current = 0;
      const chart = chartRef.current;
      if (!chart) return;
      const ohlc = chart.engine.ohlc(hoverRef.current);
      setReadout({ texts: ohlc.texts, changePct: ohlc.changePct, volume: ohlc.bar?.v ?? null, rows: chart.engine.legend(hoverRef.current) });
      placeCountdown();
    });
  };

  // Create the chart once. A coin change reuses it; only a tab switch or pane removal unmounts it.
  useEffect(() => {
    const lwc = createLwcPort(containerRef.current!);
    const engine = new PaneEngine(lwc.port);
    engine.setIndicators(indicators);
    engine.setAlertRules(alertsStore.getState().rules);
    engine.setTrades(journalStore.getState().trades);
    let shownSymbol: string | null = null;
    const data = createPaneData(
      { fetch: apiTimed, feed: chartFeed, throttled: () => useStatusStore.getState().throttled, lane },
      {
        onLoad: (candles, info) => {
          // Everything of the new coin is applied together: formats, bars, scale and range.
          if (info.resetView) {
            engine.setCoin(coinFormat(useWatchlistStore.getState().symbols[info.symbolId]));
            shownSymbol = info.symbolId;
            engine.showAlertsFor(info.symbolId);
          }
          engine.load(candles, { resetView: info.resetView });
          if (info.resetView) {
            hoverRef.current = null;
            // "Painted": the frame after the data was handed to the chart.
            requestAnimationFrame(() => switchTiming.paneCandles(paneId, info.cache));
          }
          refresh();
        },
        onOiHistory: (points) => {
          engine.setOiHistory(points);
          requestAnimationFrame(() => switchTiming.paneOi(paneId));
          refresh();
        },
        onBar: (bar) => {
          engine.applyBar(bar);
          refresh();
        },
        onOi: (tMs, oi) => {
          engine.applyOi(tMs, oi);
          refresh();
        },
        onState: setState,
      },
    );
    const gestures = createAlertGestures({
      symbol: () => shownSymbol,
      format: () => engine.priceFormat(),
      lastPrice: () => engine.lastBar()?.c ?? null,
      lines: () => engine.alertLines(),
      rule: (id) => alertsStore.getState().rules.find((r) => r.id === id),
      yOf: (price) => lwc.port.yOf(price),
      priceAt: (y) => lwc.port.priceAt(y),
      preview: (id, price) => engine.previewAlert(id, price),
      api: alertsActions,
      refresh: () => alertsStore.getState().refresh(),
      toast: (title) => void alertsStore.getState().pushToast({ title }),
    });
    const stopDrag = createStopDrag({
      symbol: () => shownSymbol,
      format: () => engine.priceFormat(),
      lines: () => engine.stopLines(),
      yOf: (price) => lwc.port.yOf(price),
      priceAt: (y) => lwc.port.priceAt(y),
      preview: (id, price) => engine.previewStop(id, price),
      moveStop,
      toast: (title) => void alertsStore.getState().pushToast({ title }),
    });
    chartRef.current = { lwc, engine, data, gestures };

    // Right-click and drag on the price pane (the top one) for price alerts, and drag for the stops
    // of open trades, which come first where both lie close together. Capture phase, so a
    // press on a line never reaches the chart, which would otherwise pan.
    const container = containerRef.current!;
    const priceY = (event: MouseEvent, clamp = false): number | null => {
      const box = lwc.paneBoxes()[0];
      if (!box) return null;
      const y = event.clientY - container.getBoundingClientRect().top - box.top;
      if (clamp) return Math.min(Math.max(y, 0), box.height);
      return y >= 0 && y <= box.height ? y : null;
    };
    const onContextMenu = (event: MouseEvent) => {
      const y = priceY(event);
      const item = y === null ? null : gestures.menuAt(y);
      const offered = y === null || shownSymbol === null ? null : tradeItemAt(lwc.port.priceAt(y), engine.lastBar()?.c ?? null, engine.priceFormat());
      const trade = offered && shownSymbol !== null ? { ...offered, symbol: shownSymbol } : null;
      if (!item && !trade) return;
      event.preventDefault();
      const rect = container.getBoundingClientRect();
      setAlertMenu({ x: event.clientX - rect.left, y: event.clientY - rect.top, item, trade });
    };
    const onDragMove = (event: MouseEvent) => {
      const y = priceY(event, true);
      if (y !== null) (stopDrag.dragging() ? stopDrag : gestures).move(y);
    };
    const onDragEnd = () => {
      window.removeEventListener('mousemove', onDragMove, true);
      window.removeEventListener('mouseup', onDragEnd, true);
      container.classList.remove('alert-dragging');
      void (stopDrag.dragging() ? stopDrag : gestures).up();
    };
    const onMouseDown = (event: MouseEvent) => {
      if (event.button !== 0) return;
      const y = priceY(event);
      if (y === null || !(stopDrag.down(y) || gestures.down(y))) return;
      event.preventDefault();
      event.stopPropagation();
      container.classList.add('alert-dragging');
      window.addEventListener('mousemove', onDragMove, true);
      window.addEventListener('mouseup', onDragEnd, true);
    };
    const onHover = (event: MouseEvent) => {
      if (gestures.dragging() || stopDrag.dragging()) return;
      const y = priceY(event);
      container.classList.toggle('alert-hover', y !== null && (stopDrag.near(y) || gestures.near(y)));
    };
    container.addEventListener('contextmenu', onContextMenu);
    container.addEventListener('mousedown', onMouseDown, true);
    container.addEventListener('mousemove', onHover);

    lwc.onPointerMove((tSec) => {
      hoverRef.current = tSec;
      crosshair.moved(paneId, tSec);
      refresh();
    });
    lwc.onViewChange(placeCountdown);
    const measure = () => {
      const boxes = lwc.paneBoxes();
      const axisWidth = lwc.axisWidth();
      setLayout((prev) =>
        prev.axisWidth === axisWidth && prev.boxes.length === boxes.length && prev.boxes.every((b, i) => b.top === boxes[i]!.top && b.height === boxes[i]!.height) ? prev : { boxes, axisWidth },
      );
    };
    lwc.onLayout(measure);
    const timer = setInterval(placeCountdown, 1000);
    return () => {
      container.removeEventListener('contextmenu', onContextMenu);
      container.removeEventListener('mousedown', onMouseDown, true);
      container.removeEventListener('mousemove', onHover);
      window.removeEventListener('mousemove', onDragMove, true);
      window.removeEventListener('mouseup', onDragEnd, true);
      clearInterval(timer);
      cancelAnimationFrame(frameRef.current);
      frameRef.current = 0;
      crosshair.unregister(paneId);
      data.dispose();
      lwc.dispose();
      chartRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The other panes of the tab show their crosshair here, on the bar that contains the hovered moment.
  useEffect(() => {
    crosshair.register(paneId, {
      tf,
      setCrosshair: (tSec) => {
        const chart = chartRef.current;
        if (!chart) return;
        const bar = tSec == null ? null : chart.engine.ohlc(tSec).bar;
        const onBar = bar && bar.t === tSec ? bar : null;
        hoverRef.current = onBar ? onBar.t : null;
        chart.lwc.setCrosshair(onBar ? onBar.t : null, onBar ? onBar.c : null);
        refresh();
      },
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paneId, tf, crosshair]);

  // Every price pane of a coin draws its price alerts; another window's change arrives as a refresh.
  useEffect(() => {
    chartRef.current?.engine.setAlertRules(alertRules);
  }, [alertRules]);

  // The stops of the coin's open trades, too.
  useEffect(() => {
    chartRef.current?.engine.setTrades(trades);
  }, [trades]);

  // The alert menu closes on any press outside it, and on Escape.
  useEffect(() => {
    if (!alertMenu) return;
    const close = (event: Event) => {
      if (event instanceof KeyboardEvent && event.key !== 'Escape') return;
      if (event.target instanceof Node && (event.target as Element).closest?.('.alert-context-menu')) return;
      setAlertMenu(null);
    };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', close);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', close);
    };
  }, [alertMenu]);

  useEffect(() => {
    chartRef.current?.engine.setIndicators(indicators);
    refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [indicators]);

  // The symbol list can arrive after the first bars: apply the coin's formats then.
  useEffect(() => {
    if (!shownSymbol) return;
    chartRef.current?.engine.setCoin(coinFormat(shownSymbol));
    refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shownSymbol?.priceDecimals, shownSymbol?.qtyDecimals]);

  useEffect(() => {
    if (listed) chartRef.current?.data.show(symbolId, tf);
  }, [symbolId, tf, listed]);

  const firstEpoch = useRef(epoch);
  useEffect(() => {
    if (epoch !== firstEpoch.current) chartRef.current?.data.reload();
  }, [epoch]);

  const store = tabsStore.getState();
  const tone = readout.changePct == null || readout.changePct === 0 ? '' : readout.changePct > 0 ? 'up' : 'down';
  const name = symbol ? symbol.base : toBinanceSymbol(symbolId);
  const editing = settingsFor ? indicators.find((i) => i.id === settingsFor) : undefined;
  const editingDef = editing ? getIndicator(editing.defId) : undefined;
  const switching = state.status === 'loading' && state.shown !== null;

  return (
    <section className="pane" aria-label={`${toBinanceSymbol(symbolId)} ${timeframeLabel(tf)} chart`}>
      <header className="pane-header">
        {onPickSymbol ? (
          <button type="button" className="pane-symbol pane-symbol-pick" aria-label={`Symbol ${name}, change`} title="Change symbol" onClick={() => setSearching(true)}>
            {name} ▾
          </button>
        ) : (
          <span className="pane-symbol">{name}</span>
        )}
        <Menu label={`${timeframeLabel(tf)} ▾`} ariaLabel="Timeframe" items={TIMEFRAMES.map((t) => ({ id: t.id, label: t.label }))} activeId={tf} onPick={(id) => store.setPaneTf(paneId, id as TimeframeId)} />
        <Menu label="ƒ Indicators" ariaLabel="Add indicator" items={listIndicators().map((d) => ({ id: d.id, label: d.name }))} onPick={(id) => store.addIndicator(paneId, id)} />
        <span className="pane-note" role="status">
          {state.status === 'error' ? '' : (state.message ?? state.oiNote ?? '')}
        </span>
        {canRemove && (
          <button type="button" className="pane-close" aria-label={`Remove the ${timeframeLabel(tf)} pane`} title="Remove pane" onClick={() => store.removePane(paneId)}>
            ✕
          </button>
        )}
        {switching && <span className="pane-progress" aria-hidden="true" />}
      </header>
      <div className="pane-ohlc">
        <span>
          O <b className={tone}>{readout.texts[0]}</b>
        </span>
        <span>
          H <b className={tone}>{readout.texts[1]}</b>
        </span>
        <span>
          L <b className={tone}>{readout.texts[2]}</b>
        </span>
        <span>
          C <b className={tone}>{readout.texts[3]}</b>
        </span>
        <span className={tone}>{formatPct(readout.changePct)}</span>
        <span className="muted">V {formatCompact(readout.volume)}</span>
      </div>
      <div className="pane-body">
        <div ref={containerRef} className="pane-canvas" />
        <Legend
          rows={readout.rows}
          boxes={layout.boxes}
          axisWidth={layout.axisWidth}
          onToggle={(id) => store.updateIndicator(paneId, id, { visible: !indicators.find((i) => i.id === id)?.visible })}
          onSettings={setSettingsFor}
          onRemove={(id) => store.removeIndicator(paneId, id)}
          onMove={(id, dir) => store.moveIndicator(paneId, id, dir)}
        />
        <div ref={countdownRef} className="candle-countdown" aria-label="Time to candle close" />
        {alertMenu && (
          <div role="menu" aria-label="Chart" className="menu-list alert-context-menu" style={{ left: alertMenu.x, top: alertMenu.y }}>
            {alertMenu.item && (
              <button
                type="button"
                role="menuitem"
                autoFocus
                onClick={() => {
                  const { item } = alertMenu;
                  setAlertMenu(null);
                  if (item) void chartRef.current?.gestures.run(item);
                }}
              >
                {alertMenu.item.text}
              </button>
            )}
            {alertMenu.trade && (
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  const { symbol: coin, side, stop } = alertMenu.trade!;
                  setAlertMenu(null);
                  openTradeForm({ symbol: coin, side, stop });
                }}
              >
                {alertMenu.trade.text}
              </button>
            )}
          </div>
        )}
        {!listed && (
          <div className="chart-overlay" role="status">
            <p>{toBinanceSymbol(symbolId)} is no longer listed on Binance.</p>
          </div>
        )}
        {listed && state.status === 'loading' && state.shown === null && <div className="chart-overlay">Loading chart…</div>}
        {listed && state.status === 'error' && (
          <div className={state.shown ? 'pane-error' : 'chart-overlay'} role="alert">
            <p>Could not load {name}: {state.message}. Retrying…</p>
            <button type="button" onClick={() => chartRef.current?.data.retry()}>
              Try again
            </button>
          </div>
        )}
      </div>
      {searching && onPickSymbol && (
        <SymbolSearch
          onPick={(id) => {
            setSearching(false);
            onPickSymbol(id);
          }}
          onClose={() => setSearching(false)}
        />
      )}
      {editing && editingDef && (
        <IndicatorSettings def={editingDef} params={editing.params} tf={tf} onApply={(params) => store.updateIndicator(paneId, editing.id, { params })} onClose={() => setSettingsFor(null)} />
      )}
    </section>
  );
}
