import { splitMultiplier, type Fundamentals, type SymbolInfo } from '@scalphelper/shared';

const MIN = 60_000;
const DAY = 24 * 60 * MIN;
/** A CoinGecko match more than this far from the futures price is another token with the same ticker. */
const PRICE_GUARD = 0.15;
const REFRESH_MS = 30 * MIN;
const SLOW_REFRESH_MS = 60 * MIN;
const MAP_MAX_AGE_MS = DAY;
const SITE_MAX_AGE_MS = 30 * DAY;
const SITES_PER_DAY = 40;
const TICK_MS = MIN;
/** After a failed call no other scheduled call is made for this long. */
const FAILURE_PAUSE_MS = 5 * MIN;
const SYMBOLS_PER_CALL = 50;
const IDS_PER_CALL = 250;
const FALLBACK_PAGES = 8;
const PER_PAGE = 250;
const COIN_PAGE_QUERY = {
  localization: 'false',
  tickers: 'false',
  market_data: 'false',
  community_data: 'false',
  developer_data: 'false',
  sparkline: 'false',
};

interface Site {
  website: string | null;
  category: string | null;
  at: number;
}

/** A record waiting for a futures price before the price guard can decide. */
interface Candidate {
  price: number;
  record: Fundamentals;
}

/** What `.data/coingecko.json` holds besides the call count. */
interface State {
  /** Base → CoinGecko id; null = no record (no match, rejected, or silenced). */
  map: Record<string, string | null>;
  candidates: Record<string, Candidate>;
  mappedAt: number;
  records: Record<string, Fundamentals>;
  refreshedAt: number;
  wantedRefreshedAt: number;
  /** By CoinGecko id. */
  sites: Record<string, Site>;
  siteDay: { day: string; count: number };
}

interface Deps {
  cg: { get(path: string, params: Record<string, string>): Promise<unknown>; used(): { used: number; cap: number } };
  symbols: { all(): SymbolInfo[] };
  futuresPrice(id: string): number | null;
  /** `.data/coingecko.json` as read at start (any shape). */
  load(): unknown;
  save(data: unknown): void;
  /** `.data/coingecko-map.json`: `{ BASE: 'coingecko-id' }`, or null for no record. */
  overrides: Record<string, string | null>;
  /** Whether `/coins/markets?symbols=` works (fixtures/coingecko.symbols.json). */
  symbolsLookup: boolean;
  now?: () => number;
  log?: (m: string) => void;
}

const isObject = (value: unknown): value is Record<string, any> => typeof value === 'object' && value !== null && !Array.isArray(value);
const num = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);
const finite = (value: unknown, fallback: number): number => (typeof value === 'number' && Number.isFinite(value) ? value : fallback);

function emptyState(): State {
  return { map: {}, candidates: {}, mappedAt: -Infinity, records: {}, refreshedAt: -Infinity, wantedRefreshedAt: -Infinity, sites: {}, siteDay: { day: '', count: 0 } };
}

function restore(raw: unknown): State {
  const state = emptyState();
  if (!isObject(raw)) return state;
  if (isObject(raw.map)) for (const [base, id] of Object.entries(raw.map)) if (typeof id === 'string' || id === null) state.map[base] = id;
  if (isObject(raw.candidates)) for (const [base, c] of Object.entries(raw.candidates)) if (isObject(c) && num(c.price) !== null && isObject(c.record)) state.candidates[base] = c as Candidate;
  if (isObject(raw.records)) for (const [base, r] of Object.entries(raw.records)) if (isObject(r) && typeof r.id === 'string') state.records[base] = r as Fundamentals;
  if (isObject(raw.sites)) for (const [id, s] of Object.entries(raw.sites)) if (isObject(s) && num(s.at) !== null) state.sites[id] = s as Site;
  state.mappedAt = finite(raw.mappedAt, -Infinity);
  state.refreshedAt = finite(raw.refreshedAt, -Infinity);
  state.wantedRefreshedAt = finite(raw.wantedRefreshedAt, -Infinity);
  if (isObject(raw.siteDay) && typeof raw.siteDay.day === 'string' && num(raw.siteDay.count) !== null) state.siteDay = { day: raw.siteDay.day, count: raw.siteDay.count };
  return state;
}

/** Only an `http:` or `https:` URL is kept. */
function safeWebsite(value: unknown): string | null {
  if (typeof value !== 'string' || value.trim() === '') return null;
  try {
    const url = new URL(value.trim());
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : null;
  } catch {
    return null;
  }
}

/**
 * The CoinGecko table: one record per listed crypto base asset, refreshed on a schedule that slows
 * down as the monthly call cap fills, saved to disk so a restart costs no call. A coin switch never
 * causes a call; only the overview coin's website is fetched, once per coin.
 */
export class FundamentalsService {
  private state: State;
  private readonly listeners: ((record: Fundamentals) => void)[] = [];
  private readonly now: () => number;
  private timer: ReturnType<typeof setInterval> | null = null;
  private ticking = false;
  private siteBusy = false;
  /** Bases of the overview coins (at most two). */
  private wanted: string[] = [];
  private pausedUntil = 0;
  /** Set when an override changed the map: the new ids need a refresh at once. */
  private needRefresh = false;

  constructor(private readonly deps: Deps) {
    this.now = deps.now ?? Date.now;
    let raw: unknown = null;
    try {
      raw = deps.load();
    } catch {
      raw = null;
    }
    this.state = restore(raw);
  }

  start(): void {
    if (this.timer) return;
    void this.tick();
    this.timer = setInterval(() => void this.tick(), TICK_MS);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  onRecord(cb: (record: Fundamentals) => void): void {
    this.listeners.push(cb);
  }

  table(): Fundamentals[] {
    const listed = new Set(this.cryptoSymbols().map((s) => s.base));
    return Object.values(this.state.records)
      .filter((r) => listed.has(r.base))
      .map((r) => this.withSite(r));
  }

  /** The overview coins: fetches each website once (kept 30 days), at most 40 a day. */
  want(symbolIds: string[]): void {
    const all = this.deps.symbols.all();
    const infos = symbolIds.map((id) => all.find((s) => s.id === id));
    this.wanted = [...new Set(infos.filter((s) => s?.kind === 'crypto').map((s) => s!.base))];
    void this.fetchSite();
  }

  /** One scheduling pass; start() calls it every 60 s. */
  async tick(): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      const { used, cap } = this.deps.cg.used();
      const share = cap > 0 ? used / cap : 1;
      if (share >= 1) return;
      const bases = [...new Set(this.cryptoSymbols().map((s) => s.base))];
      this.applyOverrides(bases);
      this.decideCandidates();
      if (this.now() < this.pausedUntil) return;
      if (share < 0.9) {
        const stale = this.now() - this.state.mappedAt > MAP_MAX_AGE_MS;
        const unknown = bases.filter((b) => !(b in this.state.map) && !(b in this.state.candidates));
        if (stale || unknown.length > 0) {
          await this.mapBases(stale ? bases : unknown);
          // A full mapping pass brings the same figures as a refresh.
          if (stale) this.state.mappedAt = this.state.refreshedAt = this.now();
        }
        const every = share < 0.8 ? REFRESH_MS : SLOW_REFRESH_MS;
        if (this.needRefresh || this.now() - this.state.refreshedAt >= every) {
          await this.refresh(this.mappedIds());
          this.state.refreshedAt = this.now();
          this.needRefresh = false;
        }
      } else if (this.wanted.length > 0) {
        const ids = this.wanted.map((base) => this.state.map[base]).filter((id): id is string => !!id);
        if (ids.length > 0 && this.now() - this.state.wantedRefreshedAt >= REFRESH_MS) {
          await this.refresh(ids);
          this.state.wantedRefreshedAt = this.now();
        }
      }
    } catch (err) {
      this.pausedUntil = this.now() + FAILURE_PAUSE_MS;
      this.deps.log?.(`CoinGecko: ${(err as Error).message}`);
    } finally {
      this.save();
      this.ticking = false;
    }
    await this.fetchSite();
  }

  private cryptoSymbols(): SymbolInfo[] {
    return this.deps.symbols.all().filter((s) => s.kind === 'crypto');
  }

  private futuresOf(base: string): number | null {
    for (const s of this.cryptoSymbols()) {
      if (s.base !== base) continue;
      const price = this.deps.futuresPrice(s.id);
      if (price !== null && price > 0) return price;
    }
    return null;
  }

  private withSite(record: Fundamentals): Fundamentals {
    const site = this.state.sites[record.id];
    return { ...record, website: site?.website ?? null, category: site?.category ?? null };
  }

  private applyOverrides(bases: string[]): void {
    for (const base of bases) {
      if (!(base in this.deps.overrides)) continue;
      const id = this.deps.overrides[base]!;
      delete this.state.candidates[base];
      if (this.state.map[base] === id && (id === null || this.state.records[base]?.id === id)) continue;
      this.state.map[base] = id;
      delete this.state.records[base];
      if (id !== null) this.needRefresh = true;
    }
  }

  /** Price guard: CoinGecko's price × the contract multiplier within 15 % of the futures price. */
  private passes(base: string, cgPrice: number, futures: number): boolean {
    const value = cgPrice * splitMultiplier(base).multiplier;
    return Math.abs(value - futures) / futures <= PRICE_GUARD;
  }

  private decideCandidates(): void {
    for (const [base, candidate] of Object.entries(this.state.candidates)) {
      const futures = this.futuresOf(base);
      if (futures === null) continue;
      delete this.state.candidates[base];
      if (this.passes(base, candidate.price, futures)) {
        this.state.map[base] = candidate.record.id;
        this.state.records[base] = candidate.record;
      } else this.state.map[base] = null;
    }
  }

  private toRecord(base: string, row: Record<string, any>): Fundamentals {
    return {
      base,
      id: String(row.id),
      name: typeof row.name === 'string' ? row.name : String(row.id),
      category: null,
      website: null,
      marketCap: num(row.market_cap),
      marketCapChgPct: num(row.market_cap_change_percentage_24h),
      volume24h: num(row.total_volume),
      circulating: num(row.circulating_supply),
      total: num(row.total_supply),
      max: num(row.max_supply),
      fdv: num(row.fully_diluted_valuation),
      updatedAt: this.now(),
    };
  }

  private rowsOf(body: unknown): Record<string, any>[] {
    return Array.isArray(body) ? body.filter((r): r is Record<string, any> => isObject(r) && typeof r.id === 'string' && typeof r.symbol === 'string') : [];
  }

  /** Finds each base's CoinGecko coin (highest market cap per ticker) and applies the price guard. */
  private async mapBases(list: string[]): Promise<void> {
    const bases = list.filter((b) => !(b in this.deps.overrides));
    if (bases.length === 0) return;
    const assetOf = (base: string) => splitMultiplier(base).asset.toLowerCase();
    const assets = [...new Set(bases.map(assetOf))];
    const best = new Map<string, Record<string, any>>();
    const take = (rows: Record<string, any>[]) => {
      for (const row of rows) {
        const symbol = String(row.symbol).toLowerCase();
        const held = best.get(symbol);
        if (!held || (num(row.market_cap) ?? -1) > (num(held.market_cap) ?? -1)) best.set(symbol, row);
      }
    };
    if (this.deps.symbolsLookup) {
      for (let i = 0; i < assets.length; i += SYMBOLS_PER_CALL) {
        const chunk = assets.slice(i, i + SYMBOLS_PER_CALL);
        take(this.rowsOf(await this.deps.cg.get('/coins/markets', { vs_currency: 'usd', symbols: chunk.join(','), include_tokens: 'top' })));
      }
    } else {
      for (let page = 1; page <= FALLBACK_PAGES; page++) {
        const rows = this.rowsOf(await this.deps.cg.get('/coins/markets', { vs_currency: 'usd', order: 'market_cap_desc', per_page: String(PER_PAGE), page: String(page) }));
        take(rows.filter((r) => assets.includes(String(r.symbol).toLowerCase())));
        if (rows.length < PER_PAGE || assets.every((a) => best.has(a))) break;
      }
    }
    for (const base of bases) {
      const row = best.get(assetOf(base));
      delete this.state.candidates[base];
      if (!row || num(row.current_price) === null) {
        this.state.map[base] = null;
        delete this.state.records[base];
        continue;
      }
      const record = this.toRecord(base, row);
      const futures = this.futuresOf(base);
      if (futures === null) {
        this.state.candidates[base] = { price: row.current_price, record };
        continue;
      }
      if (this.passes(base, row.current_price, futures)) {
        this.state.map[base] = record.id;
        this.state.records[base] = record;
      } else {
        this.state.map[base] = null;
        delete this.state.records[base];
      }
    }
  }

  private mappedIds(): string[] {
    return [...new Set(Object.values(this.state.map).filter((id): id is string => id !== null))];
  }

  /** New figures for these ids; the price guard is applied again, except to an override. */
  private async refresh(ids: string[]): Promise<void> {
    const byId = new Map<string, Record<string, any>>();
    for (let i = 0; i < ids.length; i += IDS_PER_CALL) {
      const chunk = ids.slice(i, i + IDS_PER_CALL);
      for (const row of this.rowsOf(await this.deps.cg.get('/coins/markets', { vs_currency: 'usd', ids: chunk.join(',') }))) byId.set(row.id, row);
    }
    for (const [base, id] of Object.entries(this.state.map)) {
      if (id === null || !ids.includes(id)) continue;
      const row = byId.get(id);
      if (!row) continue;
      const override = base in this.deps.overrides;
      if (!override) {
        const futures = this.futuresOf(base);
        const cgPrice = num(row.current_price);
        if (futures === null || cgPrice === null) continue;
        if (!this.passes(base, cgPrice, futures)) {
          delete this.state.records[base];
          continue;
        }
      }
      this.state.records[base] = this.toRecord(base, row);
    }
  }

  /** One page at a time, for each wanted coin in turn. */
  private async fetchSite(): Promise<void> {
    if (this.siteBusy) return;
    this.siteBusy = true;
    try {
      for (const base of this.wanted) await this.fetchSiteOf(base);
    } finally {
      this.siteBusy = false;
    }
  }

  private async fetchSiteOf(base: string): Promise<void> {
    const id = this.state.map[base];
    if (!id) return;
    const site = this.state.sites[id];
    if (site && this.now() - site.at < SITE_MAX_AGE_MS) return;
    const { used, cap } = this.deps.cg.used();
    if (used >= cap) return;
    const today = new Date(this.now()).toISOString().slice(0, 10);
    if (this.state.siteDay.day !== today) this.state.siteDay = { day: today, count: 0 };
    if (this.state.siteDay.count >= SITES_PER_DAY) return;
    this.state.siteDay.count++;
    try {
      const body = await this.deps.cg.get(`/coins/${encodeURIComponent(id)}`, COIN_PAGE_QUERY);
      const page = isObject(body) ? body : {};
      const homepage = isObject(page.links) && Array.isArray(page.links.homepage) ? page.links.homepage[0] : null;
      const category = Array.isArray(page.categories) && typeof page.categories[0] === 'string' ? page.categories[0] : null;
      this.state.sites[id] = { website: safeWebsite(homepage), category, at: this.now() };
      const record = this.state.records[base];
      if (record && record.id === id) {
        const merged = this.withSite(record);
        for (const listener of this.listeners) listener(merged);
      }
    } catch (err) {
      this.deps.log?.(`CoinGecko: ${(err as Error).message}`);
    } finally {
      this.save();
    }
  }

  private save(): void {
    try {
      this.deps.save(this.state);
    } catch (err) {
      this.deps.log?.(`Could not write the CoinGecko file: ${(err as Error).message}`);
    }
  }
}
