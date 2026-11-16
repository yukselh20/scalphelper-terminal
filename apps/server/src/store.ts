import type { SymbolInfo, WatchRow } from '@scalphelper/shared';

interface Entry {
  row: WatchRow;
  markPrice: number | null;
  oiCoins: number | null;
  /** When applyMark last ran for this symbol (unix ms). */
  markAt: number | null;
}

/** In-memory watchlist state. Tracks which rows changed since the last flush to clients. */
export class MarketStore {
  private readonly entries = new Map<string, Entry>();
  private readonly dirty = new Set<string>();
  private removed: string[] = [];
  private readonly now: () => number;

  constructor(options: { now?: () => number } = {}) {
    this.now = options.now ?? Date.now;
  }

  setSymbols(list: SymbolInfo[]): void {
    const wanted = new Set(list.map((s) => s.id));
    for (const id of [...this.entries.keys()]) {
      if (wanted.has(id)) continue;
      this.entries.delete(id);
      this.dirty.delete(id);
      this.removed.push(id);
    }
    for (const id of wanted) {
      if (this.entries.has(id)) continue;
      this.entries.set(id, {
        row: { id, price: null, chgPct: null, volUsd: null, fundingRate: null, nextFundingTime: null, oiUsd: null, oiChgPct: null },
        markPrice: null,
        oiCoins: null,
        markAt: null,
      });
      this.dirty.add(id);
    }
  }

  applyTicker(id: string, update: { price: number; chgPct: number; volUsd: number }): void {
    const entry = this.entries.get(id);
    if (!entry) return;
    this.set(entry, 'price', update.price);
    this.set(entry, 'chgPct', update.chgPct);
    this.set(entry, 'volUsd', update.volUsd);
  }

  applyMark(id: string, update: { markPrice: number; fundingRate: number; nextFundingTime: number }): void {
    const entry = this.entries.get(id);
    if (!entry) return;
    entry.markPrice = update.markPrice;
    entry.markAt = this.now();
    this.set(entry, 'fundingRate', update.fundingRate);
    this.set(entry, 'nextFundingTime', update.nextFundingTime);
    this.updateOiUsd(entry);
  }

  /** `null` clears the value, for when open interest can no longer be refreshed. */
  applyOi(id: string, oiCoins: number | null): void {
    const entry = this.entries.get(id);
    if (!entry) return;
    entry.oiCoins = oiCoins;
    this.updateOiUsd(entry);
  }

  applyOiChg(id: string, pct: number | null): void {
    const entry = this.entries.get(id);
    if (!entry) return;
    this.set(entry, 'oiChgPct', pct);
  }

  /** The futures last price; null before the first ticker frame. */
  price(id: string): number | null {
    return this.entries.get(id)?.row.price ?? null;
  }

  /** The predicted funding rate and when its mark-price frame arrived; null before the first frame. */
  funding(id: string): { rate: number; at: number } | null {
    const entry = this.entries.get(id);
    if (!entry || entry.row.fundingRate === null || entry.markAt === null) return null;
    return { rate: entry.row.fundingRate, at: entry.markAt };
  }

  oiCoins(id: string): number | null {
    return this.entries.get(id)?.oiCoins ?? null;
  }

  snapshot(): WatchRow[] {
    return [...this.entries.values()].map((e) => ({ ...e.row }));
  }

  /** Rows changed since the previous call. */
  takeDirty(): WatchRow[] {
    const rows: WatchRow[] = [];
    for (const id of this.dirty) {
      const entry = this.entries.get(id);
      if (entry) rows.push({ ...entry.row });
    }
    this.dirty.clear();
    return rows;
  }

  /** Symbol ids removed since the previous call. */
  takeRemoved(): string[] {
    const out = this.removed;
    this.removed = [];
    return out;
  }

  private updateOiUsd(entry: Entry): void {
    const value = entry.oiCoins != null && entry.markPrice != null ? entry.oiCoins * entry.markPrice : null;
    this.set(entry, 'oiUsd', value);
  }

  private set<K extends Exclude<keyof WatchRow, 'id'>>(entry: Entry, key: K, value: WatchRow[K]): void {
    if (entry.row[key] === value) return;
    entry.row[key] = value;
    this.dirty.add(entry.row.id);
  }
}
