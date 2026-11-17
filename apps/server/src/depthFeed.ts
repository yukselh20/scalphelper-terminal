import { toBinanceSymbol, type DepthReading } from '@scalphelper/shared';
import type { StreamSocket } from './binanceStream';
import { DepthBook, parseDepthEvent, type DepthSnapshot } from './depthBook';

/** Coins served at once across all windows. */
const MAX_COINS = 2;
const TICK_MS = 1000;
/** Readings kept for the average: one minute. */
const WINDOW = 60;
/** At most one snapshot per coin in this time; also the retry delay after a failed one. */
const SNAPSHOT_GAP_MS = 10_000;
/**
 * A coin's first snapshot (weight 20) waits until it has been shown this long, as the 1h ratio
 * series do: stepping through coins faster than this costs no depth weight at all. Measured before
 * this wait: one coin per 1.5 s spent 600-760 of 2,400 weight a minute on snapshots alone.
 */
export const DEPTH_DWELL_MS = 2000;

export const depthStreamName = (id: string) => `${toBinanceSymbol(id).toLowerCase()}@depth@500ms`;

interface Coin {
  id: string;
  book: DepthBook;
  readings: number[];
  /** When the last snapshot was asked; -Infinity before the first. */
  askedAt: number;
  /** When the coin was added: no snapshot before DEPTH_DWELL_MS after it. */
  addedAt: number;
  inFlight: boolean;
  /** A snapshot is needed (new coin, gap, stale, reconnect) but waits for the 10 s gap. */
  wanted: boolean;
  /** Bumped on every reset, so a snapshot asked before it is not used after it. */
  generation: number;
}

interface Deps {
  /** On `wss://fstream.binance.com/public/stream`: the depth streams are only served there. */
  socket: StreamSocket;
  /**
   * `/fapi/v1/depth`, limit 1000, preload lane. `wanted` turns false once the answer would be
   * thrown away (coin left, gap, reconnect): a request still waiting in the lane is then not sent.
   */
  snapshot(id: string, wanted: () => boolean): Promise<DepthSnapshot>;
  bandPct: number;
  now?: () => number;
  setTimer?: typeof setInterval;
  clearTimer?: typeof clearInterval;
}

const round2 = (value: number) => Math.round(value * 100) / 100;

/**
 * Local order books for the Market Overview coins: one diff stream each on the `/public` socket,
 * synced from a REST snapshot, read once a second within the depth band.
 */
export class DepthFeed {
  private readonly coins = new Map<string, Coin>();
  private readonly listeners: ((id: string, reading: DepthReading) => void)[] = [];
  private readonly now: () => number;
  private readonly setTimer: typeof setInterval;
  private readonly clearTimer: typeof clearInterval;
  private timer: ReturnType<typeof setInterval> | null = null;
  private running = false;
  private open = false;
  private nextId = 1;

  constructor(private readonly deps: Deps) {
    this.now = deps.now ?? Date.now;
    this.setTimer = deps.setTimer ?? setInterval;
    this.clearTimer = deps.clearTimer ?? clearInterval;
    deps.socket.on('open', () => {
      this.open = true;
      // A reconnect may have lost events: every book starts over.
      for (const coin of this.coins.values()) this.resetCoin(coin);
      this.subscribe([...this.coins.keys()], 'SUBSCRIBE');
      for (const coin of this.coins.values()) this.askSnapshot(coin);
    });
    deps.socket.on('close', () => {
      this.open = false;
      // No events reach the books now: stop reading them until the next sync.
      for (const coin of this.coins.values()) this.resetCoin(coin);
    });
    deps.socket.on('message', (message) => this.handle(message));
  }

  /** At most 2; opens the socket for the first, closes it with none. */
  setCoins(ids: string[]): void {
    const next = [...new Set(ids)].slice(0, MAX_COINS);
    const removed = [...this.coins.keys()].filter((id) => !next.includes(id));
    const added = next.filter((id) => !this.coins.has(id));
    if (removed.length === 0 && added.length === 0) return;
    for (const id of removed) this.coins.delete(id);
    if (this.open) this.subscribe(removed, 'UNSUBSCRIBE');
    for (const id of added) {
      this.coins.set(id, { id, book: new DepthBook(this.deps.bandPct), readings: [], askedAt: -Infinity, addedAt: this.now(), inFlight: false, wanted: true, generation: 0 });
    }
    if (this.coins.size === 0) {
      this.halt();
      return;
    }
    if (!this.running) {
      this.running = true;
      this.deps.socket.start();
      this.timer = this.setTimer(() => this.tick(), TICK_MS);
    }
    if (this.open) {
      this.subscribe(added, 'SUBSCRIBE');
      for (const id of added) this.askSnapshot(this.coins.get(id)!);
    }
  }

  onReading(cb: (id: string, reading: DepthReading) => void): void {
    this.listeners.push(cb);
  }

  stop(): void {
    this.coins.clear();
    this.halt();
  }

  private halt(): void {
    if (this.timer !== null) this.clearTimer(this.timer);
    this.timer = null;
    if (this.running) this.deps.socket.stop();
    this.running = false;
    this.open = false;
  }

  private subscribe(ids: string[], method: 'SUBSCRIBE' | 'UNSUBSCRIBE'): void {
    if (ids.length === 0) return;
    this.deps.socket.send({ method, params: ids.map(depthStreamName), id: this.nextId++ });
  }

  private resetCoin(coin: Coin): void {
    coin.book.reset();
    coin.readings = [];
    coin.generation++;
    coin.wanted = true;
  }

  /** Asks now when the coin has stayed long enough and the 10 s gap allows, else leaves it to the tick. */
  private askSnapshot(coin: Coin): void {
    coin.wanted = true;
    const now = this.now();
    if (coin.inFlight || !this.open || now - coin.addedAt < DEPTH_DWELL_MS || now - coin.askedAt < SNAPSHOT_GAP_MS) return;
    coin.wanted = false;
    coin.inFlight = true;
    coin.askedAt = this.now();
    const generation = coin.generation;
    this.deps.snapshot(coin.id, () => this.coins.get(coin.id) === coin && coin.generation === generation).then(
      (snapshot) => {
        coin.inFlight = false;
        if (this.coins.get(coin.id) !== coin) return;
        if (coin.generation !== generation) {
          coin.wanted = true;
          return;
        }
        if (coin.book.setSnapshot(snapshot) === 'stale') this.askSnapshot(coin);
      },
      () => {
        coin.inFlight = false;
        // Retried by the tick once the 10 s gap has passed.
        coin.wanted = true;
      },
    );
  }

  private handle(message: any): void {
    if (!message || typeof message.stream !== 'string' || !message.stream.includes('@depth')) return;
    const event = parseDepthEvent(message.data);
    if (!event) return;
    const coin = this.coins.get(event.symbolId);
    if (!coin) return;
    if (coin.book.onEvent(event) === 'gap') {
      coin.readings = [];
      coin.generation++;
      this.askSnapshot(coin);
    }
  }

  private tick(): void {
    for (const coin of this.coins.values()) {
      if (coin.wanted) this.askSnapshot(coin);
      const reading = coin.book.reading();
      if (!reading || !Number.isFinite(reading.bidPct) || reading.bidPct < 0 || reading.bidPct > 100) {
        coin.readings = [];
        continue;
      }
      coin.readings.push(reading.bidPct);
      if (coin.readings.length > WINDOW) coin.readings.splice(0, coin.readings.length - WINDOW);
      const avg = coin.readings.reduce((sum, v) => sum + v, 0) / coin.readings.length;
      const out: DepthReading = { t: this.now(), bidPct: round2(reading.bidPct), avgBidPct: round2(avg), bandPct: round2(reading.bandPct) };
      for (const listener of this.listeners) listener(coin.id, out);
    }
  }
}
