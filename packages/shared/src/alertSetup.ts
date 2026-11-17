import type { AlertCondition, SetupParams } from './alerts';
import { ago, MIN_CLOSED } from './checklist/rows/divergence';
import { fundingText } from './checklist/rows/funding';
import { crowdReading } from './checklist/rows/positioning';
import { formatCompact, formatPrice } from './format';
import { divergenceState, divKey, type DivergenceKind, type DivergenceOpts } from './indicators/divergence';
import { rsiOf } from './indicators/rsi';
import { stochK } from './indicators/stochrsi';
import type { RatioPoint } from './overview';
import type { Candle, SymbolInfo, WatchRow } from './types';
import type { MarketFilter } from './workspace';

// The setup rule's five conditions (long; the short rule mirrors each). Stage 1 (gain rank and
// volume) reads only the watchlist rows; the daily open, the crowd and the divergence are read for
// the short list only.

export interface Stage1Pick {
  symbol: string;
  gainRank: number;
  volRank: number;
  /** Coins of the market that have a 24h % and a volume: what the ranks count. */
  of: number;
  chgPct: number;
  volUsd: number;
}

const byId = (a: { id: string }, b: { id: string }) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/**
 * The coins passing conditions 1 and 2, ordered by gain rank: among the top N by 24h % (largest
 * loss for short) and either within the first M by 24h volume or at least `minVolUsd` (when > 0).
 */
export function setupStage1(rows: WatchRow[], symbols: SymbolInfo[], market: MarketFilter, p: SetupParams): Stage1Pick[] {
  const inMarket = new Set(symbols.filter((s) => market === 'all' || s.kind === market).map((s) => s.id));
  const eligible = rows.filter(
    (r): r is WatchRow & { chgPct: number; volUsd: number } => inMarket.has(r.id) && r.chgPct != null && Number.isFinite(r.chgPct) && r.volUsd != null && Number.isFinite(r.volUsd),
  );
  const sign = p.side === 'long' ? -1 : 1;
  const byGain = [...eligible].sort((a, b) => sign * (a.chgPct - b.chgPct) || byId(a, b));
  const volRank = new Map([...eligible].sort((a, b) => b.volUsd - a.volUsd || byId(a, b)).map((r, i) => [r.id, i + 1]));
  const out: Stage1Pick[] = [];
  for (let i = 0; i < byGain.length && i < p.topN; i++) {
    const r = byGain[i]!;
    const v = volRank.get(r.id)!;
    if (v <= p.maxRank || (p.minVolUsd > 0 && r.volUsd >= p.minVolUsd)) {
      out.push({ symbol: r.id, gainRank: i + 1, volRank: v, of: eligible.length, chgPct: r.chgPct, volUsd: r.volUsd });
    }
  }
  return out;
}

const RANK_SET: Record<MarketFilter, (of: number) => string> = {
  crypto: (of) => `${of} crypto`,
  tradfi: (of) => `${of} TradFi`,
  all: (of) => `all ${of}`,
};
/** '+38.2 %', '−12.0 %', '0.0 %'. */
const signed1 = (value: number) => `${value > 0 ? '+' : value < 0 ? '−' : ''}${Math.abs(value).toFixed(1)} %`;
const round6 = (value: number) => Number(value.toFixed(6));

export function gainCondition(pick: Stage1Pick, p: SetupParams, market: MarketFilter): AlertCondition {
  return { label: p.side === 'long' ? 'Top gainer' : 'Top loser', held: true, text: `#${pick.gainRank} of ${RANK_SET[market](pick.of)} · ${signed1(pick.chgPct)}` };
}

export function volumeCondition(pick: Stage1Pick, _p: SetupParams, _market: MarketFilter): AlertCondition {
  return { label: 'Volume', held: true, text: `#${pick.volRank} of ${pick.of} · $${formatCompact(pick.volUsd)}` };
}

/** Last price against today's UTC 1D open: above for long, below for short. `decimals` = the coin's price format. */
export function dailyCondition(price: number | null, dayOpen: number | null, side: 'long' | 'short', decimals: number): AlertCondition {
  const label = side === 'long' ? 'Daily green' : 'Daily red';
  if (price == null || dayOpen == null || !(dayOpen > 0) || !Number.isFinite(price)) return { label, held: null, text: 'n/a · waiting for the daily candle' };
  const where = price > dayOpen ? 'above' : price < dayOpen ? 'below' : 'at';
  const held = side === 'long' ? price > dayOpen : price < dayOpen;
  const text = `${formatPrice(price, decimals)} ${where} open ${formatPrice(dayOpen, decimals)} (${signed1((price / dayOpen - 1) * 100)})`;
  return { label, held, text };
}

/** Funding as supporting text: native rate first, and who pays at the Funding row's default thresholds. */
function fundingPart(row: WatchRow | null, hours: number | null): string {
  const rate = row?.fundingRate;
  if (rate == null || !Number.isFinite(rate) || !hours) return '';
  const per8h = round6((rate * 8) / hours);
  const pays = per8h <= -0.02 ? ', shorts pay' : per8h >= 0.05 ? ', longs pay' : '';
  return ` · funding ${fundingText(rate, hours)}${pays}`;
}

/**
 * Condition 4: the accounts' majority on the other side. Long: the newest 5m share long under 50 %,
 * and with confirmation the Long/short row's reading `shorts` (at or below its own p-low). Short
 * mirrors. Funding is text only.
 */
export function crowdCondition(p5m: RatioPoint[] | null, p1h: RatioPoint[] | null, p: SetupParams, row: WatchRow | null, fundingHours: number | null): AlertCondition {
  const long = p.side === 'long';
  const label = long ? 'Shorts majority' : 'Longs majority';
  if (!p5m || (p.confirmPercentile && !p1h)) return { label, held: null, text: 'n/a · loading' };
  const newest = p5m.at(-1);
  if (!newest) return { label, held: null, text: 'n/a · no data yet' };
  const funding = fundingPart(row, fundingHours);
  if (!p.confirmPercentile) {
    const value = round6(newest.long * 100);
    return { label, held: long ? value < 50 : value > 50, text: `${value.toFixed(1)} % long${funding}` };
  }
  const reading = crowdReading(p5m, p1h!, { highPct: p.highPct, lowPct: p.lowPct, days: p.days });
  if ('na' in reading) return { label, held: null, text: `n/a · ${reading.na}` };
  const band = long ? `p${p.lowPct} ${reading.low.toFixed(1)}` : `p${p.highPct} ${reading.high.toFixed(1)}`;
  return { label, held: reading.side === (long ? 'shorts' : 'longs'), text: `${reading.value.toFixed(1)} % long · ${p.days}d ${band}${funding}` };
}

const KIND_TEXT: Record<DivergenceKind, string> = { bull: 'Bull', bear: 'Bear', hiddenBull: 'H Bull', hiddenBear: 'H Bear' };
const OSCILLATORS = {
  rsi: { name: 'RSI', zone: { low: 30, high: 70 }, of: (candles: Candle[]) => rsiOf(candles.map((c) => c.c), 14) },
  stoch: { name: 'Stoch RSI', zone: { low: 20, high: 80 }, of: (candles: Candle[]) => stochK(candles, 14, 14, 3) },
} as const;

/**
 * Condition 5: a fresh divergence of the side's kinds (regular, and hidden when on) on RSI 14,
 * Stoch RSI 14/14/3 or either (the youngest; RSI first on a tie), not cancelled by a later close
 * beyond its second pivot. `divKey` names the divergence that holds.
 */
export function divergenceCondition(candles: Candle[] | null, p: SetupParams): AlertCondition & { divKey: string | null } {
  const label = `Divergence ${p.divTf}`;
  if (!candles) return { label, held: null, text: 'n/a · loading', divKey: null };
  if (candles.length - 1 < MIN_CLOSED) return { label, held: null, text: 'n/a · not enough history', divKey: null };
  const kinds: DivergenceKind[] = p.side === 'long' ? ['bull', ...(p.hidden ? (['hiddenBull'] as const) : [])] : ['bear', ...(p.hidden ? (['hiddenBear'] as const) : [])];
  const which = p.osc === 'either' ? (['rsi', 'stoch'] as const) : ([p.osc] as const);
  let best: { name: string; div: NonNullable<ReturnType<typeof divergenceState>['div']>; age: number } | null = null;
  let cancelled: { name: string; kind: DivergenceKind } | null = null;
  for (const key of which) {
    const osc = OSCILLATORS[key];
    const opts: DivergenceOpts = { left: p.left, right: p.right, minBars: p.min, maxBars: p.max, hidden: p.hidden, ...(p.zone ? { zone: osc.zone } : {}) };
    const state = divergenceState(candles, osc.of(candles), opts, p.fresh, kinds);
    if (state.status === 'fresh' && (!best || state.age! < best.age)) best = { name: osc.name, div: state.div!, age: state.age! };
    if (state.status === 'cancelled' && !cancelled) cancelled = { name: osc.name, kind: state.div!.kind };
  }
  if (best) return { label, held: true, text: `${best.name} ${KIND_TEXT[best.div.kind]}, confirmed ${ago(best.age)}`, divKey: divKey(best.div, candles) };
  if (cancelled) {
    const below = cancelled.kind === 'bull' || cancelled.kind === 'hiddenBull';
    return { label, held: false, text: `${cancelled.name} ${KIND_TEXT[cancelled.kind]} cancelled · a close ${below ? 'below' : 'above'} its pivot`, divKey: null };
  }
  return { label, held: false, text: `none in the last ${p.fresh} bars`, divKey: null };
}
