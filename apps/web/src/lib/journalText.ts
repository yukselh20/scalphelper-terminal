import { formatCompact, isOpen, isPending, STAGES, type ContextReading, type GroupStats, type JournalStats, type TradeContext, type TradeExit, type TradeView, type Verdict } from '@scalphelper/shared';

const DASH = '–';

/** '+1.24 %', '−0.80 %', '0.00 %'. */
export function signedPct(value: number | null | undefined, digits = 2): string {
  if (value == null || !Number.isFinite(value)) return DASH;
  const text = Math.abs(value).toFixed(digits);
  return `${Number(text) === 0 ? '' : value > 0 ? '+' : '−'}${text} %`;
}

/** '+1.1 R', '−0.5 R'. */
export function signedR(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return DASH;
  const text = Math.abs(value).toFixed(2);
  return `${Number(text) === 0 ? '' : value > 0 ? '+' : '−'}${text} R`;
}

export const tone = (value: number | null | undefined) => (value == null || !Number.isFinite(value) || value === 0 ? '' : value > 0 ? 'up' : 'down');

const EXITS: Record<TradeExit['kind'], string> = { stop: 'stop', target: 'target', time: '24 h', manual: 'by hand', delisted: 'delisted' };

export function statusText(trade: TradeView): string {
  const end = trade.exit ? EXITS[trade.exit.kind] : null;
  if (trade.void) return end ? `void · would have ended: ${end}` : 'void';
  if (isPending(trade)) return end ? `${end} · pending` : 'pending';
  return end ?? 'open';
}

/** Open, and neither a close nor a void was asked for: it can be closed and its stop moved. */
export const isRunning = (trade: TradeView) => isOpen(trade) && trade.closeAskedAt === null && trade.voidAskedAt === null;

/** Only for a trade that can still be voided. */
export const canVoid = (trade: TradeView, now: number, windowMs: number) => isRunning(trade) && now - trade.t <= windowMs;

const pad = (n: number) => String(n).padStart(2, '0');
/** '25 Dec 14:32', local time. */
export function dayClock(t: number): string {
  const d = new Date(t);
  return `${d.getDate()} ${d.toLocaleString('en-US', { month: 'short' })} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

const reading = (r: ContextReading) => (r.lean === 'long' || r.lean === 'short' ? `${r.text} (${r.lean})` : r.text);

/** The saved context as label and text, in the order it is shown. */
export function contextLines(trade: TradeView): [string, string][] {
  const f = trade.context ?? trade.fast;
  const missing = trade.context?.missing ?? {};
  const na = (key: string) => (missing[key] ? `n/a · ${missing[key]}` : trade.context ? 'n/a' : 'being read…');
  const lines: [string, string][] = [
    ['Funding', f.fundingPct === null ? 'n/a' : `${signedPct(f.fundingPct, 4)}${f.fundingHours ? ` / ${f.fundingHours}h` : ''}`],
    [`OI change ${f.oiWindowMin}m`, f.oiChgPct === null ? 'n/a' : signedPct(f.oiChgPct)],
    ['24h change', f.chgPct === null ? 'n/a' : signedPct(f.chgPct)],
    ['Volume', f.volRank ? `#${f.volRank.position} of ${f.volRank.of} ${f.volRank.kind === 'crypto' ? 'crypto' : 'TradFi'} · $${formatCompact(f.volUsd)}` : 'n/a'],
    ['Order book', f.book ? `bids ${f.book.bidPct.toFixed(1)} % within ±${Number(f.book.bandPct.toFixed(2))} % · ${f.book.source}` : na('order book')],
  ];
  const c: TradeContext | null = trade.context;
  if (!c) return [...lines, ['Rest', 'being read…']];
  lines.push(
    ['Long/short', c.longShort ? `${c.longShort.longPct.toFixed(1)} % long · percentile ${Math.round(c.longShort.percentile)} of 7 days` : na('long/short')],
    ['RSI div 4h', reading(c.rsiDiv4h)],
    ['RSI div 1D', reading(c.rsiDiv1d)],
    ['Stoch div 4h', reading(c.stochDiv4h)],
    ['Stoch div 1D', reading(c.stochDiv1d)],
    ['BTC 4h', reading(c.btcTrend4h)],
    ['BTC 1D', reading(c.btcTrend1d)],
    ['BTC 24h', c.btcChgPct === null ? 'n/a' : signedPct(c.btcChgPct)],
    ['Checklist', c.checklist ? `${c.checklist.lean.lean.toUpperCase()} · ${c.checklist.lean.long} long · ${c.checklist.lean.short} short · ${c.checklist.lean.neutral} neutral` : na('checklist')],
  );
  return lines;
}

/** 'too few to judge (12 of 30 trades, 5 of 15 days)', 'early, no verdict'; '' once judged. */
export function stageText(stats: Pick<GroupStats, 'stage' | 'n' | 'days'>): string {
  if (stats.stage === 'judged') return '';
  if (stats.stage === 'early') return `early, no verdict (${stats.n} of ${STAGES.verdictTrades} trades)`;
  return `too few to judge (${stats.n} of ${STAGES.minTrades} trades, ${stats.days} of ${STAGES.minDays} days)`;
}

const VERDICTS: Record<Verdict, string> = {
  winning: 'Making money: the 95 % interval of the day mean is above zero.',
  losing: 'Losing money: the 95 % interval of the day mean is below zero.',
  notProven: 'Not proven: the 95 % interval of the day mean includes zero.',
};
export const verdictText = (verdict: Verdict | null) => (verdict ? VERDICTS[verdict] : null);

/** '2 open · 1 pending: not in these numbers yet · 3 void, mean −1.20 R'. Voids always show, with what they made. */
export function restText({ open, pending, flagged, void: v }: Pick<JournalStats, 'open' | 'pending' | 'flagged' | 'void'>): string {
  return [
    open > 0 ? `${open} open` : '',
    pending > 0 ? `${pending} pending: not in these numbers yet` : '',
    flagged > 0 ? `${flagged} with a minute that could not be checked` : '',
    v.n > 0 ? `${v.n} void${v.measured > 0 ? `, mean ${signedR(v.meanR)}` : ''}` : '',
  ].filter(Boolean).join(' · ');
}
