/*
 * A local order book for one USDⓈ-M futures symbol, kept from one REST snapshot plus the diff
 * stream. Binance, "How to manage a local order book correctly" (USDⓈ-M futures, read 2026-11-17):
 *
 *   1. Open a stream to wss://fstream.binance.com/public/stream?streams=btcusdt@depth.
 *   2. Buffer the events you receive from the stream. For same price, latest received update covers
 *      the previous one.
 *   3. Get a depth snapshot from https://fapi.binance.com/fapi/v1/depth?symbol=BTCUSDT&limit=1000.
 *   4. Drop any event where u is < lastUpdateId in the snapshot.
 *   5. The first processed event should have U <= lastUpdateId AND u >= lastUpdateId.
 *   6. While listening to the stream, each new event's pu should be equal to the previous event's u,
 *      otherwise initialize the process from step 3.
 *   7. The data in each event is the absolute quantity for a price level.
 *   8. If the quantity is 0, remove the price level.
 *   9. Receiving an event that removes a price level that is not in your local order book can happen
 *      and is normal.
 *
 * Rule 5 means a snapshot whose lastUpdateId is below the first buffered event's U can never be
 * joined to the stream: it is 'stale' and another one is needed.
 */
import { toSymbolId } from '@scalphelper/shared';

export interface DepthEvent {
  U: number;
  u: number;
  pu: number;
  b: [string, string][];
  a: [string, string][];
}

export interface DepthSnapshot {
  lastUpdateId: number;
  bids: [string, string][];
  asks: [string, string][];
}

/** Events kept while waiting for a snapshot (500 ms each: well over a minute). */
const MAX_BUFFER = 200;
/** Float slack when testing whether a level lies inside the band. */
const EPSILON = 1e-9;

const isLevels = (value: unknown): value is [string, string][] => Array.isArray(value);

/** A `depthUpdate` payload (the `data` of a combined-stream frame), or null. */
export function parseDepthEvent(data: unknown): (DepthEvent & { symbolId: string }) | null {
  if (!data || typeof data !== 'object') return null;
  const d = data as Record<string, unknown>;
  if (d.e !== 'depthUpdate' || typeof d.s !== 'string') return null;
  if (typeof d.U !== 'number' || typeof d.u !== 'number' || typeof d.pu !== 'number') return null;
  if (!Number.isFinite(d.U) || !Number.isFinite(d.u) || !Number.isFinite(d.pu)) return null;
  if (!isLevels(d.b) || !isLevels(d.a)) return null;
  return { symbolId: toSymbolId(d.s), U: d.U, u: d.u, pu: d.pu, b: d.b, a: d.a };
}

export class DepthBook {
  private readonly bids = new Map<number, number>();
  private readonly asks = new Map<number, number>();
  private buffer: DepthEvent[] = [];
  private isSynced = false;
  /** `u` of the last applied event; null right after a snapshot that no buffered event reached. */
  private lastU: number | null = null;
  private snapshotId = 0;
  /**
   * The snapshot's deepest bid and ask: the range known in full. Diffs carry every level of the
   * book, so a level beyond these would sit next to a gap of levels that never changed.
   */
  private extentBid = Infinity;
  private extentAsk = -Infinity;

  constructor(private readonly bandPct: number) {}

  get synced(): boolean {
    return this.isSynced;
  }

  /** Before sync: buffers. After: applies, or reports a gap (the book is then unsynced and empty). */
  onEvent(event: DepthEvent): 'buffered' | 'applied' | 'gap' {
    if (!this.isSynced) {
      this.buffer.push(event);
      if (this.buffer.length > MAX_BUFFER) this.buffer.splice(0, this.buffer.length - MAX_BUFFER);
      return 'buffered';
    }
    if (this.lastU === null) {
      // Rule 4: older than the snapshot, nothing to apply.
      if (event.u < this.snapshotId) return 'applied';
      // Rule 5.
      if (event.U > this.snapshotId) return this.gap(event);
    } else if (event.pu !== this.lastU) {
      return this.gap(event);
    }
    this.apply(event);
    return 'applied';
  }

  /** 'stale' when the snapshot is older than the first buffered event allows: ask for another. */
  setSnapshot(snapshot: DepthSnapshot): 'synced' | 'stale' {
    const id = snapshot.lastUpdateId;
    const pending = this.buffer.filter((e) => e.u >= id);
    this.clearBook();
    if (pending.length > 0 && pending[0]!.U > id) return 'stale';
    for (let i = 1; i < pending.length; i++) if (pending[i]!.pu !== pending[i - 1]!.u) {
      this.buffer = pending.slice(i);
      return 'stale';
    }
    this.setLevels(this.bids, snapshot.bids);
    this.setLevels(this.asks, snapshot.asks);
    for (const price of this.bids.keys()) if (price < this.extentBid) this.extentBid = price;
    for (const price of this.asks.keys()) if (price > this.extentAsk) this.extentAsk = price;
    this.snapshotId = id;
    this.lastU = null;
    this.isSynced = true;
    this.buffer = [];
    for (const event of pending) this.apply(event);
    return 'synced';
  }

  /** null unless synced with both sides non-empty and best bid < best ask. */
  reading(): { bidPct: number; bandPct: number } | null {
    if (!this.isSynced || this.bids.size === 0 || this.asks.size === 0) return null;
    let bestBid = -Infinity;
    for (const price of this.bids.keys()) if (price > bestBid) bestBid = price;
    let bestAsk = Infinity;
    for (const price of this.asks.keys()) if (price < bestAsk) bestAsk = price;
    if (!(bestBid < bestAsk)) return null;
    const mid = (bestBid + bestAsk) / 2;
    // Both sides over the same distance: the band, or less when the snapshot did not reach it.
    const covered = Math.min(this.bandPct, ((mid - this.extentBid) / mid) * 100, ((this.extentAsk - mid) / mid) * 100);
    if (!(covered > 0)) return null;
    const low = mid * (1 - covered / 100) * (1 - EPSILON);
    const high = mid * (1 + covered / 100) * (1 + EPSILON);
    let bidNotional = 0;
    for (const [price, qty] of this.bids) if (price >= low) bidNotional += price * qty;
    let askNotional = 0;
    for (const [price, qty] of this.asks) if (price <= high) askNotional += price * qty;
    const total = bidNotional + askNotional;
    if (!(total > 0) || !Number.isFinite(total)) return null;
    return { bidPct: (bidNotional / total) * 100, bandPct: covered };
  }

  reset(): void {
    this.clearBook();
    this.buffer = [];
  }

  private gap(event: DepthEvent): 'gap' {
    this.reset();
    // The event after the gap is the start of the next sync's buffer.
    this.buffer.push(event);
    return 'gap';
  }

  private clearBook(): void {
    this.bids.clear();
    this.asks.clear();
    this.isSynced = false;
    this.lastU = null;
    this.extentBid = Infinity;
    this.extentAsk = -Infinity;
  }

  private apply(event: DepthEvent): void {
    this.setLevels(this.bids, event.b, (price) => price >= this.extentBid);
    this.setLevels(this.asks, event.a, (price) => price <= this.extentAsk);
    this.lastU = event.u;
  }

  private setLevels(side: Map<number, number>, levels: [string, string][], keep?: (price: number) => boolean): void {
    for (const level of levels) {
      const price = Number(level?.[0]);
      const qty = Number(level?.[1]);
      if (!Number.isFinite(price) || !Number.isFinite(qty) || price <= 0 || qty < 0) continue;
      if (keep && !keep(price)) continue;
      if (qty === 0) side.delete(price);
      else side.set(price, qty);
    }
  }
}
