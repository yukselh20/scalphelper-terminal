import type { BinanceRest } from './binanceRest';
import type { Lane } from './budget';
import { costOf, type Cost } from './weights';

const MINUTE = 60_000;

export interface WeightMinute {
  minuteStartMs: number;
  /** Our own weight table summed over the calls started in this minute. */
  counted: number;
  /** Largest `X-MBX-USED-WEIGHT-1M` seen for a request started in this minute; null when none came. */
  header: number | null;
  /** Sorted by path. */
  endpoints: { path: string; calls: number; weight: number }[];
  /** Per budget lane: weight and OI-history requests started in this minute, sorted by lane. */
  lanes: { lane: Lane; weight: number; oiHist: number }[];
}

interface Bucket {
  header: number | null;
  paths: Map<string, { calls: number; weight: number }>;
  lanes: Map<Lane, { weight: number; oiHist: number }>;
}

/**
 * Diagnostic: which endpoint spends the request weight, per calendar minute (Binance's window).
 * Wraps the REST client, so every call is seen, whichever lane or code path made it. Set
 * WEIGHT_LOG=1 to have the backend print one line a minute.
 */
export class WeightLog {
  private readonly now: () => number;
  private readonly buckets = new Map<number, Bucket>();

  constructor(options: { now?: () => number } = {}) {
    this.now = options.now ?? Date.now;
  }

  wrap(rest: BinanceRest): BinanceRest {
    return {
      get: <T>(path: string, params?: Record<string, string | number>) => {
        const cost = costOf(path, params);
        const entry = this.bucket(this.now()).paths;
        const row = entry.get(path) ?? { calls: 0, weight: 0 };
        row.calls++;
        row.weight += cost.budget === 'weight' ? cost.weight : 0;
        entry.set(path, row);
        return rest.get<T>(path, params);
      },
      pausedUntil: () => rest.pausedUntil(),
    };
  }

  /** A request the budget started in `lane` (the budget's `onStart`). */
  noteLane(lane: Lane, cost: Cost): void {
    const lanes = this.bucket(this.now()).lanes;
    const row = lanes.get(lane) ?? { weight: 0, oiHist: 0 };
    if (cost.budget === 'weight') row.weight += cost.weight;
    else row.oiHist++;
    lanes.set(lane, row);
  }

  noteHeader(used: number, requestStartedAtMs: number): void {
    if (!Number.isFinite(used)) return;
    const bucket = this.bucket(requestStartedAtMs);
    bucket.header = Math.max(bucket.header ?? 0, used);
  }

  /** The finished minutes, oldest first, removed from the log; with `includeCurrent` the running one too. */
  take(options: { includeCurrent?: boolean } = {}): WeightMinute[] {
    const current = Math.floor(this.now() / MINUTE) * MINUTE;
    const out: WeightMinute[] = [];
    for (const start of [...this.buckets.keys()].sort((a, b) => a - b)) {
      if (start >= current && !options.includeCurrent) continue;
      const bucket = this.buckets.get(start)!;
      this.buckets.delete(start);
      const endpoints = [...bucket.paths].map(([path, row]) => ({ path, ...row })).sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
      const lanes = [...bucket.lanes].map(([lane, row]) => ({ lane, ...row })).sort((a, b) => (a.lane < b.lane ? -1 : 1));
      out.push({ minuteStartMs: start, counted: endpoints.reduce((sum, e) => sum + e.weight, 0), header: bucket.header, endpoints, lanes });
    }
    return out;
  }

  static format(minute: WeightMinute): string {
    const time = new Date(minute.minuteStartMs).toISOString().slice(11, 16);
    const parts = [...minute.endpoints].sort((a, b) => b.weight - a.weight || b.calls - a.calls).map((e) => `${e.path} ${e.weight} (${e.calls} calls)`);
    const lanes = minute.lanes.map((l) => `${l.lane} ${l.weight} w + ${l.oiHist} oiHist`);
    return `Weight ${time} UTC: header ${minute.header ?? 'none'}, counted ${minute.counted} | ${parts.join(', ')}${lanes.length > 0 ? ` | lanes: ${lanes.join(', ')}` : ''}`;
  }

  private bucket(atMs: number): Bucket {
    const start = Math.floor(atMs / MINUTE) * MINUTE;
    let bucket = this.buckets.get(start);
    if (!bucket) {
      bucket = { header: null, paths: new Map(), lanes: new Map() };
      this.buckets.set(start, bucket);
    }
    return bucket;
  }
}
