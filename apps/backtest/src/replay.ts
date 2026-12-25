import {
  crowdCondition,
  dailyCondition,
  divergenceCondition,
  eventStep,
  gainCondition,
  setupStage1,
  shortlistStep,
  toBinanceSymbol,
  volumeCondition,
  type AlertCondition,
  type Candle,
  type RatioPoint,
  type SetupParams,
  type ShortlistState,
} from '@scalphelper/shared';
import { lastClosedOpen } from './history';
import type { Snapshot } from './market';
import type { CondNo, Variant } from './variants';

export interface TimelineLike {
  snapshots(fromMs: number, toMs: number): Iterable<Snapshot>;
}

/** What the replay reads per coin (`CoinHistory` implements it). */
export interface HistoryAt {
  candlesAt(binance: string, tf: '1h' | '4h', tMs: number): Candle[] | null;
  ratiosAt(binance: string, tMs: number): { p5m: RatioPoint[]; p1h: RatioPoint[] };
}

export interface SignalRow {
  variant: string;
  side: 'long' | 'short';
  /** App symbol id, e.g. `HUMAUSDT_PERP`. */
  symbol: string;
  checkMs: number;
  conditions: AlertCondition[];
  divKey: string | null;
}

interface VariantState {
  v: Variant;
  assume: Set<CondNo>;
  list: ShortlistState;
  seen: Map<string, string | undefined>;
  cooldown: Map<string, number>;
}

const assumed = (label: string): AlertCondition => ({ label, held: true, text: 'assumed' });
const LABELS: Record<CondNo, (side: 'long' | 'short', tf: string) => string> = {
  1: (s) => (s === 'long' ? 'Top gainer' : 'Top loser'),
  2: () => 'Volume',
  3: (s) => (s === 'long' ? 'Daily green' : 'Daily red'),
  4: (s) => (s === 'long' ? 'Shorts majority' : 'Longs majority'),
  5: (_s, tf) => `Divergence ${tf}`,
};
const MEMO_LIMIT = 50_000;

const divParamsKey = (p: SetupParams) => [p.side, p.divTf, p.osc, p.hidden, p.fresh, p.right, p.left, p.min, p.max, p.zone].join(',');
const crowdParamsKey = (p: SetupParams) => [p.side, p.confirmPercentile, p.lowPct, p.highPct, p.days].join(',');

/**
 * Replays every variant over the checks in [startMs, toMs]: the live funnel (stage 1 picks, short
 * list, conditions 4–5 for listed coins) and the shared event rule, each variant with its own state.
 * Signals from `signalsFromMs` on are passed to `onSignal`; earlier ones only warm the state.
 * Divergence results are shared across checks of the same closed bar and across variants with the
 * same divergence inputs; ratio series are read once per coin and check.
 */
export function replay(
  timeline: TimelineLike,
  history: HistoryAt,
  variants: Variant[],
  range: { startMs: number; signalsFromMs: number; toMs: number },
  onSignal: (s: SignalRow, snap: Snapshot) => void,
): { checks: number; naCrowd: number; naDiv: number } {
  const states: VariantState[] = variants.map((v) => ({ v, assume: new Set(v.assume), list: { list: [], admitted: [] }, seen: new Map(), cooldown: new Map() }));
  const divMemo = new Map<string, ReturnType<typeof divergenceCondition>>();
  const stats = { checks: 0, naCrowd: 0, naDiv: 0 };

  for (const snap of timeline.snapshots(range.startMs, range.toMs)) {
    stats.checks++;
    const t = snap.tMs;
    const ratioCache = new Map<string, { p5m: RatioPoint[]; p1h: RatioPoint[] }>();
    const crowdCache = new Map<string, AlertCondition>();
    const rows = new Map(snap.rows.map((r) => [r.id, r]));
    const decimals = new Map(snap.symbols.map((s) => [s.id, s.priceDecimals]));
    const pickCache = new Map<string, ReturnType<typeof setupStage1>>();
    const dailyCache = new Map<string, AlertCondition>();
    if (divMemo.size > MEMO_LIMIT) divMemo.clear();

    const divergence = (id: string, p: SetupParams) => {
      const key = `${id}|${lastClosedOpen(p.divTf, t)}|${divParamsKey(p)}`;
      let c = divMemo.get(key);
      if (!c) divMemo.set(key, (c = divergenceCondition(history.candlesAt(toBinanceSymbol(id), p.divTf, t), p)));
      return c;
    };
    const crowd = (id: string, p: SetupParams) => {
      const key = `${id}|${crowdParamsKey(p)}`;
      let c = crowdCache.get(key);
      if (!c) {
        let r = ratioCache.get(id);
        if (!r) ratioCache.set(id, (r = history.ratiosAt(toBinanceSymbol(id), t)));
        crowdCache.set(key, (c = crowdCondition(r.p5m, p.confirmPercentile ? r.p1h : null, p, null, null)));
      }
      return c;
    };

    states.forEach((st, index) => {
      const { v, assume } = st;
      const p = v.params;
      const stageParams: SetupParams = { ...p, ...(assume.has(1) ? { topN: Infinity } : {}), ...(assume.has(2) ? { maxRank: Infinity } : {}) };
      const pickKey = `${p.side}|${stageParams.topN}|${stageParams.maxRank}|${stageParams.minVolUsd}`;
      let picks = pickCache.get(pickKey);
      if (!picks) pickCache.set(pickKey, (picks = setupStage1(snap.rows, snap.symbols, 'crypto', stageParams)));
      const pickOf = new Map(picks.map((pick) => [pick.symbol, pick]));
      const daily = (id: string) => {
        const key = `${p.side}|${id}`;
        let c = dailyCache.get(key);
        if (!c) dailyCache.set(key, (c = dailyCondition(rows.get(id)?.price ?? null, snap.dayOpen(id), p.side, decimals.get(id) ?? 6)));
        return c;
      };
      const step = shortlistStep(st.list, picks, (id) => (assume.has(3) ? true : daily(id).held), v.cap, t);
      st.list = step.state;
      for (const id of step.left) st.seen.delete(id);

      for (const id of st.list.list) {
        const pick = pickOf.get(id)!;
        const label = (k: CondNo) => LABELS[k](p.side, p.divTf);
        const div = assume.has(5) ? null : divergence(id, p);
        const crowdC = assume.has(4) ? assumed(label(4)) : crowd(id, p);
        const conditions: AlertCondition[] = [
          assume.has(1) ? assumed(label(1)) : gainCondition(pick, p, 'crypto'),
          assume.has(2) ? assumed(label(2)) : volumeCondition(pick, p, 'crypto'),
          assume.has(3) ? assumed(label(3)) : daily(id),
          crowdC,
          div ? { label: div.label, held: div.held, text: div.text } : assumed(label(5)),
        ];
        if (index === 0) {
          if (crowdC.held === null) stats.naCrowd++;
          if (div && div.held === null) stats.naDiv++;
        }
        const divKey = div ? div.divKey : null;
        const r = eventStep({ conditions, divKey, seen: st.seen.get(id), arming: false, cooldownUntil: st.cooldown.get(id), cooldownMs: v.cooldownMs, now: t });
        st.seen.set(id, r.seen);
        if (!r.fire) continue;
        st.cooldown.set(id, r.cooldownUntil!);
        if (t >= range.signalsFromMs) onSignal({ variant: v.id, side: p.side, symbol: id, checkMs: t, conditions, divKey }, snap);
      }
    });
  }
  return stats;
}
