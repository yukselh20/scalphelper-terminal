import { toBinanceInterval, toBinanceSymbol, type BinanceStatus, type TimeframeId } from '@scalphelper/shared';
import { parseKline, parseMarkArr, parseTickerArr, type KlineUpdate } from './feeds';
import type { MarketStore } from './store';

/** The part of ReconnectingSocket this class needs (lets tests pass a fake). */
export interface StreamSocket {
  start(): void;
  stop(): void;
  send(payload: unknown): boolean;
  on(event: 'open' | 'close', listener: () => void): unknown;
  on(event: 'message', listener: (message: any) => void): unknown;
  on(event: 'status', listener: (status: BinanceStatus) => void): unknown;
}

export const ALL_MARKET_STREAMS = ['!ticker@arr', '!markPrice@arr@1s'];

// Binance USD-M WebSocket limits, from the "Connect" page of the market-streams docs, read 2026-11-14:
// "WebSocket connections have a limit of 10 incoming messages per second" (exceeding it disconnects)
// and "A single connection can listen to a maximum of 1024 streams".
/** Shortest time between two SUBSCRIBE / UNSUBSCRIBE messages: 4 per second, well under the limit. */
export const CONTROL_MIN_GAP_MS = 250;
export const MAX_STREAMS = 1024;
/** Streams named in one control message; a larger change is split. */
export const MAX_PARAMS_PER_MESSAGE = 200;

/** Binance's time is known this long after a ticker frame (one comes every second). */
const CLOCK_FRESH_MS = 10_000;
/** The PC clock moved against the running time by more than this: it was set, or the PC slept. */
const CLOCK_JUMP_MS = 2_000;

export function klineStreamName(symbolId: string, tf: TimeframeId): string {
  return `${toBinanceSymbol(symbolId).toLowerCase()}@kline_${toBinanceInterval(tf)}`;
}

/**
 * Owns the one upstream Binance connection. All-market ticker and mark-price frames go into the store;
 * kline streams are subscribed on demand and re-subscribed after every reconnect.
 */
export class BinanceStream {
  private wanted = new Set<string>();
  private subscribed = new Set<string>();
  private current: BinanceStatus = 'reconnecting';
  private nextId = 1;
  private lastControlAt = -Infinity;
  private controlTimer: NodeJS.Timeout | null = null;
  private everOpened = false;
  /** When the last all-market ticker frame arrived; alerts pause when it is too old. */
  private lastTickerAt = -Infinity;
  /** Binance's time in the last ticker frame, with the two local clocks at its arrival. */
  private stamp: { binance: number; mono: number; wall: number } | null = null;
  /** The connection came back and the reconnect listeners have not been told yet. */
  private reconnectPending = false;
  private readonly reconnectListeners: Array<() => void> = [];
  private readonly klineListeners: Array<(update: KlineUpdate) => void> = [];
  private readonly statusListeners: Array<(status: BinanceStatus) => void> = [];

  constructor(private readonly deps: { socket: StreamSocket; store: MarketStore }) {
    const { socket } = deps;
    socket.on('open', () => {
      this.subscribed = new Set();
      this.lastControlAt = -Infinity;
      this.cancelTimer();
      // Listeners refetch history after a reconnect, so they hear of it only once every wanted
      // stream is subscribed again: bars that close after that refetch then still reach them.
      if (this.everOpened) this.reconnectPending = true;
      this.everOpened = true;
      this.sync();
    });
    socket.on('close', () => {
      this.subscribed = new Set();
      this.cancelTimer();
    });
    socket.on('status', (status) => {
      this.current = status;
      for (const listener of this.statusListeners) listener(status);
    });
    socket.on('message', (message) => this.handle(message));
  }

  start(): void {
    this.deps.socket.start();
  }

  stop(): void {
    this.deps.socket.stop();
  }

  status(): BinanceStatus {
    return this.current;
  }

  onKline(listener: (update: KlineUpdate) => void): void {
    this.klineListeners.push(listener);
  }

  onStatus(listener: (status: BinanceStatus) => void): void {
    this.statusListeners.push(listener);
  }

  /**
   * Called each time the connection comes back after a loss (kline bars may have been missed), once
   * every wanted stream has been subscribed again.
   */
  onReconnect(listener: () => void): void {
    this.reconnectListeners.push(listener);
  }

  /** Replaces the set of kline streams we want (names from `klineStreamName`). */
  setKlineStreams(streams: Iterable<string>): void {
    this.wanted = new Set(streams);
    this.sync();
  }

  private cancelTimer(): void {
    if (this.controlTimer) clearTimeout(this.controlTimer);
    this.controlTimer = null;
  }

  /**
   * Sends at most one control message per CONTROL_MIN_GAP_MS. What to send is worked out when the
   * message goes out, so any number of changes made in between collapse into their net effect.
   * New streams go out before dropped ones are removed: a coin step then subscribes the new coin
   * without waiting a gap behind the old coin's UNSUBSCRIBE. Only when subscribing first would pass
   * MAX_STREAMS are the dropped streams removed first.
   */
  private sync(): void {
    if (this.controlTimer) return;
    const wait = this.lastControlAt + CONTROL_MIN_GAP_MS - Date.now();
    if (wait > 0) {
      this.controlTimer = setTimeout(() => {
        this.controlTimer = null;
        this.sync();
      }, wait);
      this.controlTimer.unref?.();
      return;
    }
    const remove = [...this.subscribed].filter((s) => !this.wanted.has(s)).slice(0, MAX_PARAMS_PER_MESSAGE);
    const add = [...this.wanted].filter((s) => !this.subscribed.has(s)).slice(0, MAX_PARAMS_PER_MESSAGE);
    const addFits = this.subscribed.size + add.length <= MAX_STREAMS;
    if (add.length > 0 && (addFits || remove.length === 0)) {
      if (!this.deps.socket.send({ method: 'SUBSCRIBE', params: add, id: this.nextId++ })) return;
      for (const s of add) this.subscribed.add(s);
    } else if (remove.length > 0) {
      if (!this.deps.socket.send({ method: 'UNSUBSCRIBE', params: remove, id: this.nextId++ })) return;
      for (const s of remove) this.subscribed.delete(s);
    } else {
      this.tellReconnect();
      return;
    }
    this.lastControlAt = Date.now();
    this.tellReconnect();
    this.sync(); // schedules the next message if anything is left
  }

  private tellReconnect(): void {
    if (!this.reconnectPending) return;
    for (const s of this.wanted) if (!this.subscribed.has(s)) return;
    this.reconnectPending = false;
    for (const listener of this.reconnectListeners) listener();
  }

  /** Milliseconds since the last ticker frame; Infinity before the first. */
  tickerAgeMs(): number {
    return Date.now() - this.lastTickerAt;
  }

  /**
   * Binance's time: the last ticker frame's own time plus what has passed since. Never ahead of
   * Binance and never turned back. Null without a frame of the last 10 s, and after the PC clock was
   * set or the PC slept, until the next frame.
   */
  binanceNow(): number | null {
    if (!this.stamp) return null;
    const passed = performance.now() - this.stamp.mono;
    const wall = Date.now() - this.stamp.wall;
    return passed > CLOCK_FRESH_MS || Math.abs(wall - passed) > CLOCK_JUMP_MS ? null : this.stamp.binance + Math.floor(passed);
  }

  private noteTime(data: unknown): void {
    let at = -Infinity;
    for (const d of Array.isArray(data) ? data : []) if (Number.isFinite(d?.E)) at = Math.max(at, d.E);
    if (at === -Infinity) return;
    this.stamp = { binance: Math.max(at, this.binanceNow() ?? -Infinity), mono: performance.now(), wall: Date.now() };
  }

  private handle(message: any): void {
    if (!message || typeof message.stream !== 'string') return;
    const { stream, data } = message;
    const { store } = this.deps;
    if (stream === '!ticker@arr') {
      this.lastTickerAt = Date.now();
      this.noteTime(data);
      for (const u of parseTickerArr(data)) store.applyTicker(u.id, u);
    } else if (stream.startsWith('!markPrice@arr')) {
      for (const u of parseMarkArr(data)) store.applyMark(u.id, u);
    } else if (stream.includes('@kline_')) {
      const update = parseKline(data);
      if (update) for (const listener of this.klineListeners) listener(update);
    }
  }
}
