export interface OiSample {
  /** Unix milliseconds. */
  t: number;
  /** Open interest in coins. */
  oi: number;
}

/** How far a sample may be from where we want it and still count (history is 5-minute data). */
const SLACK_MS = 6 * 60_000;

/** Short per-symbol open-interest history, used for the "OI change over the last N minutes" column. */
export class OiHistory {
  private readonly bySymbol = new Map<string, OiSample[]>();

  private retentionMs: number;

  constructor(
    private readonly windowMs: number,
    private readonly minRetentionMs: number,
  ) {
    this.retentionMs = minRetentionMs;
  }

  /** Keeps samples this long (alert windows longer than the column's); never below the constructor's value. */
  setRetention(ms: number): void {
    if (Number.isFinite(ms)) this.retentionMs = Math.max(this.minRetentionMs, ms);
  }

  add(id: string, t: number, oi: number): void {
    if (!Number.isFinite(t) || !Number.isFinite(oi)) return;
    let list = this.bySymbol.get(id);
    if (!list) {
      list = [];
      this.bySymbol.set(id, list);
    }
    let i = list.length;
    while (i > 0 && list[i - 1]!.t > t) i--;
    if (i > 0 && list[i - 1]!.t === t) list[i - 1] = { t, oi };
    else list.splice(i, 0, { t, oi });

    const oldest = list[list.length - 1]!.t - this.retentionMs;
    let drop = 0;
    while (drop < list.length && list[drop]!.t < oldest) drop++;
    if (drop > 0) list.splice(0, drop);
  }

  samples(id: string): OiSample[] {
    return [...(this.bySymbol.get(id) ?? [])];
  }

  /** Newest sample at or before `now - window`, if it is close enough to that moment to be meaningful. */
  private base(id: string, now: number, windowMs = this.windowMs): OiSample | null {
    const list = this.bySymbol.get(id);
    if (!list) return null;
    const cutoff = now - windowMs;
    for (let i = list.length - 1; i >= 0; i--) {
      const sample = list[i]!;
      if (sample.t <= cutoff) return sample.t >= cutoff - SLACK_MS ? sample : null;
    }
    return null;
  }

  /** True when the newest sample is too old to present as the current open interest. */
  isStale(id: string, now: number): boolean {
    const list = this.bySymbol.get(id);
    const latest = list?.[list.length - 1];
    return !latest || latest.t < now - SLACK_MS;
  }

  coversWindow(id: string, now: number): boolean {
    return this.base(id, now) !== null;
  }

  /** Percent change of the latest sample against the one a window ago; null when either is missing. */
  changePct(id: string, now: number): number | null {
    return this.changePctOver(id, now, this.windowMs);
  }

  /** As changePct, over any window (alerts); null when the history does not reach back that far. */
  changePctOver(id: string, now: number, windowMs: number): number | null {
    const list = this.bySymbol.get(id);
    const latest = list?.[list.length - 1];
    if (!latest || latest.t < now - SLACK_MS) return null;
    const base = this.base(id, now, windowMs);
    if (!base || base.oi === 0) return null;
    return (latest.oi / base.oi - 1) * 100;
  }

  /** Plain data for the on-disk cache: { symbolId: [[t, oi], ...] }. */
  dump(): Record<string, [number, number][]> {
    const out: Record<string, [number, number][]> = {};
    for (const [id, list] of this.bySymbol) out[id] = list.map((s) => [s.t, s.oi]);
    return out;
  }

  /** Restores a dump, ignoring anything malformed or older than the retention. */
  load(data: unknown, now: number): void {
    if (!data || typeof data !== 'object') return;
    for (const [id, list] of Object.entries(data as Record<string, unknown>)) {
      if (!Array.isArray(list)) continue;
      for (const pair of list) {
        if (!Array.isArray(pair) || pair.length < 2) continue;
        const t = Number(pair[0]);
        if (t < now - this.retentionMs || t > now) continue;
        this.add(id, t, Number(pair[1]));
      }
    }
  }
}
