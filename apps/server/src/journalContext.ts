import {
  checklistNeeds,
  cleanParams,
  defaultChecklist,
  evaluateChecklist,
  getCheck,
  needKey,
  type CheckData,
  type ContextReading,
  type DepthReading,
  type FastContext,
  type FundingSample,
  type MarketFilter,
  type Need,
  type SymbolInfo,
  type TimeframeId,
  type TradeContext,
  type WatchRow,
  type WorkspaceFile,
} from '@scalphelper/shared';
import { emptyCheckData, loadCheckData, type CheckSources } from './checkLoader';
import { DepthBook, type DepthSnapshot } from './depthBook';

export const BTC_ID = 'BTCUSDT_PERP';
/** The context is sealed this long after the entry with whatever has arrived. */
export const SEAL_AFTER_MS = 60_000;
/** An order book reading older than this is not the book at the entry. */
const DEPTH_FRESH_MS = 5_000;
/** Fewer hourly points say nothing about the coin's own range (as in the Long/short row). */
const MIN_HOURLY = 48;
const WEEK_MS = 7 * 86_400_000;

const RATIOS: Need[] = [
  { kind: 'ratio', ratio: 'longShort', period: '5m' },
  { kind: 'ratio', ratio: 'longShort', period: '1h' },
];
const BARS: Need[] = [
  { kind: 'candles', tf: '4h' },
  { kind: 'candles', tf: '1d' },
];

interface Deps extends CheckSources {
  store: { snapshot(): WatchRow[] };
  symbols: { all(): SymbolInfo[]; fundingHours(id: string): number | null };
  workspace: { get(): WorkspaceFile };
  /** `/fapi/v1/depth` in the alerts lane, for a coin the Market Overview does not show. */
  depthSnapshot(id: string, wanted: () => boolean): Promise<DepthSnapshot>;
  bandPct: number;
  oiWindowMin: number;
  /** Binance's time; null when it is not known. */
  now(): number | null;
  /** A clock that only runs forward, for ages. */
  monotonic?(): number;
  setTimer?(fn: () => void, ms: number): unknown;
  clearTimer?(timer: unknown): void;
}

/** What was in memory at the entry: the saved part, and what the checklist rows read from it. */
export interface EntryMoment {
  fast: FastContext;
  row: WatchRow | null;
  symbol: SymbolInfo | null;
  rank: CheckData['rank'];
  depth: DepthReading | null;
  /** A copy: what is sampled later is not part of the entry. */
  fundingHist: FundingSample[];
}

const NA = (reason: string): ContextReading => ({ lean: 'na', text: `n/a · ${reason}` });

/** The context when nothing more than the entry's own readings will ever be known. */
export function contextWithout(fast: FastContext, reason: string, sealedAt: number): TradeContext {
  const na = NA(reason);
  return { ...fast, longShort: null, rsiDiv4h: na, rsiDiv1d: na, stochDiv4h: na, stochDiv1d: na, btcTrend4h: na, btcTrend1d: na, checklist: null, missing: { 'long/short': reason, checklist: reason, ...(fast.book ? {} : { 'order book': reason }) }, sealedAt };
}

/** Percent of accounts long, and how much of the coin's last 7 days of hourly points is at or below it. */
export function longShortReading(data: Pick<CheckData, 'ratios' | 'reasons'>): { longPct: number; percentile: number } | { na: string } {
  for (const need of RATIOS) if (data.reasons[needKey(need)]) return { na: data.reasons[needKey(need)]! };
  const newest = data.ratios['longShort:5m']?.at(-1);
  const hourly = data.ratios['longShort:1h'] ?? [];
  if (!newest) return { na: 'no data' };
  const from = (hourly.at(-1)?.t ?? 0) - WEEK_MS;
  const week = hourly.filter((p) => p.t > from);
  if (week.length < MIN_HOURLY) return { na: `not enough history (${week.length} h)` };
  return { longPct: newest.long * 100, percentile: (week.filter((p) => p.long <= newest.long).length / week.length) * 100 };
}

/** What the market looked like when a trade was logged. */
export class JournalContext {
  private readonly monotonic: () => number;
  private readonly setTimer: NonNullable<Deps['setTimer']>;
  private readonly clearTimer: NonNullable<Deps['clearTimer']>;
  private readonly depth = new Map<string, { reading: DepthReading; at: number }>();

  constructor(private readonly deps: Deps) {
    this.monotonic = deps.monotonic ?? (() => performance.now());
    this.setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer = deps.clearTimer ?? ((timer) => clearTimeout(timer as NodeJS.Timeout));
  }

  /** Every order book reading of the Market Overview's coins. */
  noteDepth(id: string, reading: DepthReading): void {
    this.depth.set(id, { reading, at: this.monotonic() });
  }

  /** The readings in memory now. No request. */
  moment(id: string): EntryMoment {
    const rows = this.deps.store.snapshot();
    const symbols = this.deps.symbols.all();
    const row = rows.find((r) => r.id === id) ?? null;
    const symbol = symbols.find((s) => s.id === id) ?? null;
    const kind = symbol?.kind ?? 'crypto';
    const own = this.rank(id, rows, symbols, kind);
    const filter = this.deps.workspace.get().settings.marketFilter;
    const shown = this.rank(id, rows, symbols, filter);
    const held = this.depth.get(id);
    const depth = held && this.monotonic() - held.at <= DEPTH_FRESH_MS ? held.reading : null;
    return {
      row,
      symbol,
      rank: shown ? { ...shown, market: filter } : null,
      depth,
      fundingHist: [...this.deps.funding.samples(id)],
      fast: {
        fundingPct: row?.fundingRate ?? null,
        fundingHours: this.deps.symbols.fundingHours(id),
        oiChgPct: row?.oiChgPct ?? null,
        oiWindowMin: this.deps.oiWindowMin,
        chgPct: row?.chgPct ?? null,
        volUsd: row?.volUsd ?? null,
        volRank: own ? { ...own, kind } : null,
        btcChgPct: rows.find((r) => r.id === BTC_ID)?.chgPct ?? null,
        book: depth ? { bidPct: depth.avgBidPct, bandPct: depth.bandPct, source: '60 s average' } : null,
      },
    };
  }

  /**
   * Reads the rest in the alerts lane. Resolves when all is in, or 60 s after the entry with what
   * there is; anything newer than the entry is dropped. Never rejects.
   */
  async capture(id: string, atMs: number, moment: EntryMoment): Promise<TradeContext> {
    const rows = this.deps.workspace.get().settings.checklist ?? defaultChecklist();
    const needs = new Map([...checklistNeeds(rows), ...BARS, ...RATIOS].map((need) => [needKey(need), need]));
    needs.delete('row');
    needs.delete('depth');
    const data = emptyCheckData(moment);
    const btc = emptyCheckData({ row: null, symbol: null });
    let sealed = false;
    const wanted = { wanted: () => !sealed };
    let book = moment.fast.book;
    let bookWhy = '';
    const readBook = async () => {
      if (book) return;
      try {
        const depth = new DepthBook(this.deps.bandPct);
        depth.setSnapshot(await this.deps.depthSnapshot(id, wanted.wanted));
        const reading = depth.reading();
        if (sealed) return;
        if (!reading) bookWhy = 'no reading';
        else {
          book = { bidPct: reading.bidPct, bandPct: reading.bandPct, source: 'single snapshot' };
          data.depth = { t: atMs, bidPct: reading.bidPct, avgBidPct: reading.bidPct, bandPct: reading.bandPct };
        }
      } catch {
        bookWhy = 'no data';
      }
    };
    let timer: unknown;
    const limit = new Promise<void>((resolve) => {
      timer = this.setTimer(resolve, Math.max(0, atMs + SEAL_AFTER_MS - (this.deps.now() ?? atMs)));
    });
    await Promise.race([Promise.all([loadCheckData(this.deps, id, [...needs.values()], data, wanted), loadCheckData(this.deps, BTC_ID, BARS, btc, wanted), readBook()]), limit]);
    this.clearTimer(timer);
    sealed = true;

    const late = `not read within ${SEAL_AFTER_MS / 1000} s`;
    const seal = (held: CheckData, list: Iterable<Need>) => {
      for (const tf of Object.keys(held.candles) as TimeframeId[]) held.candles[tf] = held.candles[tf]!.filter((c) => c.t * 1000 <= atMs);
      for (const tf of Object.keys(held.oi) as TimeframeId[]) held.oi[tf] = held.oi[tf]!.filter((p) => p.t * 1000 <= atMs);
      for (const key of Object.keys(held.ratios)) held.ratios[key] = held.ratios[key]!.filter((p) => p.t <= atMs);
      for (const need of list) {
        const absent = need.kind === 'candles' ? !held.candles[need.tf] : need.kind === 'oi' ? !held.oi[need.tf] : need.kind === 'ratio' ? !held.ratios[`${need.ratio}:${need.period}`] : false;
        if (absent) held.reasons[needKey(need)] ??= late;
      }
    };
    if (data.fundingHist) data.fundingHist = moment.fundingHist;
    seal(data, needs.values());
    seal(btc, BARS);

    if (!data.depth) data.reasons.depth = bookWhy || late;
    const longShort = longShortReading(data);
    const evaluated = evaluateChecklist(rows, data);
    const read = (from: CheckData, defId: string, tf: TimeframeId): ContextReading => {
      const def = getCheck(defId)!;
      const { lean, text } = def.evaluate(from, cleanParams(def, { tf }));
      return { lean, text };
    };
    return {
      ...moment.fast,
      book,
      longShort: 'na' in longShort ? null : longShort,
      rsiDiv4h: read(data, 'rsiDiv', '4h'),
      rsiDiv1d: read(data, 'rsiDiv', '1d'),
      stochDiv4h: read(data, 'stochDiv', '4h'),
      stochDiv1d: read(data, 'stochDiv', '1d'),
      btcTrend4h: read(btc, 'trend', '4h'),
      btcTrend1d: read(btc, 'trend', '1d'),
      checklist: { lean: evaluated.lean, rows: evaluated.rows.map((r) => ({ label: r.label, lean: r.result.lean, text: r.result.text })) },
      missing: { ...('na' in longShort ? { 'long/short': longShort.na } : {}), ...(book ? {} : { 'order book': bookWhy || late }) },
      sealedAt: this.deps.now() ?? atMs + SEAL_AFTER_MS,
    };
  }

  private rank(id: string, rows: WatchRow[], symbols: SymbolInfo[], market: MarketFilter): { position: number; of: number } | null {
    const inMarket = new Set(symbols.filter((s) => market === 'all' || s.kind === market).map((s) => s.id));
    const own = rows.find((r) => r.id === id)?.volUsd;
    if (own == null || !inMarket.has(id)) return null;
    const volumes = rows.filter((r) => inMarket.has(r.id) && r.volUsd != null).map((r) => r.volUsd!);
    return { position: volumes.filter((v) => v > own).length + 1, of: volumes.length };
  }
}
