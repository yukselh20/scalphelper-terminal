import { dayMeanCi } from './dayStats';
import { isOpen, isPending, movesInForce, TRADE_HORIZONS, type Confidence, type TradeHorizonId, type TradeMode, type TradeSide, type TradeView } from './journal';

export const STAGES = { minTrades: 30, minDays: 15, verdictTrades: 100 } as const;

/** 'tooFew': no numbers are shown. 'early': numbers without a verdict. 'judged': the verdict counts. */
export type Stage = 'tooFew' | 'early' | 'judged';
export type Verdict = 'winning' | 'losing' | 'notProven';

export const stageOf = (trades: number, days: number): Stage => (trades < STAGES.minTrades || days < STAGES.minDays ? 'tooFew' : trades < STAGES.verdictTrades ? 'early' : 'judged');

export interface GroupStats {
  n: number;
  days: number;
  stage: Stage;
  winRate: number;
  meanR: number;
  dayMean: number;
  ci95: [number, number];
  meanNet: number;
  /** Mean of net % minus BTC's side-signed return over the same window. */
  meanNetMinusBtc: number;
  /** Mean net % at each horizon whatever the exit, over the trades that have it; null for none. */
  horizons: Record<TradeHorizonId, number | null>;
}

export interface JournalStats {
  all: GroupStats;
  /** Only at stage 'judged'. */
  verdict: Verdict | null;
  open: number;
  /** Waiting for candles, funding or BTC's price; in none of the numbers. */
  pending: number;
  /** In the numbers, but with a minute that could not be checked. */
  flagged: number;
  void: { n: number; measured: number; meanR: number };
  bySide: { key: TradeSide; stats: GroupStats }[];
  byConfidence: { key: Confidence; stats: GroupStats }[];
  /** Whether a tightened stop was ever in force. */
  byStopMove: { key: 'moved' | 'notMoved'; stats: GroupStats }[];
  /** Most trades first. A trade counts in each of its tags. */
  byTag: { key: string; stats: GroupStats }[];
}

type Done = TradeView & { result: NonNullable<TradeView['result']> };
const isDone = (t: TradeView): t is Done => t.result !== null;
const mean = (a: number[]) => (a.length ? a.reduce((s, v) => s + v, 0) / a.length : NaN);
const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);

function group(trades: Done[]): GroupStats {
  const { days, dayMean, ci95 } = dayMeanCi(trades.map((t) => ({ value: t.result.netPct, day: dayOf(t.t) })));
  const horizon = (id: TradeHorizonId) => {
    const values = trades.flatMap((t) => (t.horizons[id] ? [t.horizons[id].netPct] : []));
    return values.length > 0 ? mean(values) : null;
  };
  return {
    n: trades.length,
    days,
    stage: stageOf(trades.length, days),
    winRate: trades.length ? trades.filter((t) => t.result.netPct > 0).length / trades.length : NaN,
    meanR: mean(trades.map((t) => t.result.r)),
    dayMean,
    ci95,
    meanNet: mean(trades.map((t) => t.result.netPct)),
    meanNetMinusBtc: mean(trades.map((t) => t.result.netPct - t.result.btcPct)),
    horizons: Object.fromEntries(TRADE_HORIZONS.map(({ id }) => [id, horizon(id)])) as GroupStats['horizons'],
  };
}

/** Statistics of the real or the paper trades. Void trades are counted apart and in nothing else. */
export function journalStats(trades: TradeView[], mode: TradeMode): JournalStats {
  const own = trades.filter((t) => t.mode === mode);
  const valid = own.filter((t) => t.void === null);
  const done = valid.filter(isDone);
  const voided = own.filter((t) => t.void !== null);
  const all = group(done);
  const tags = new Map<string, { key: string; trades: Done[] }>();
  for (const trade of done) {
    for (const tag of trade.tags) {
      const found = tags.get(tag.toLowerCase());
      if (found) found.trades.push(trade);
      else tags.set(tag.toLowerCase(), { key: tag, trades: [trade] });
    }
  }
  const voidR = voided.filter(isDone).map((t) => t.result.r);
  return {
    all,
    verdict: all.stage !== 'judged' ? null : all.ci95[0] > 0 ? 'winning' : all.ci95[1] < 0 ? 'losing' : 'notProven',
    open: valid.filter((t) => isOpen(t) && !isPending(t)).length,
    pending: valid.filter(isPending).length,
    flagged: done.filter((t) => t.exit?.partial).length,
    void: { n: voided.length, measured: voidR.length, meanR: mean(voidR) },
    bySide: (['long', 'short'] as const).map((key) => ({ key, stats: group(done.filter((t) => t.side === key)) })),
    byConfidence: ([1, 2, 3] as const).map((key) => ({ key, stats: group(done.filter((t) => t.confidence === key)) })),
    byStopMove: (['moved', 'notMoved'] as const).map((key) => ({ key, stats: group(done.filter((t) => movesInForce(t).length > 0 === (key === 'moved'))) })),
    byTag: [...tags.values()].sort((a, b) => b.trades.length - a.trades.length || (a.key < b.key ? -1 : 1)).map(({ key, trades: list }) => ({ key, stats: group(list) })),
  };
}
