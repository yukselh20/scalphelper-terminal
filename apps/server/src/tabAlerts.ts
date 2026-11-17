import {
  cleanParams,
  crowdedSideOf,
  defaultChecklist,
  evaluateChecklist,
  getCheck,
  needKey,
  ratioKey,
  scopeSymbols,
  type AlertRule,
  type AlertStatus,
  type Candle,
  type CheckData,
  type ChecklistRow,
  type FundingSample,
  type Need,
  type RatioKind,
  type RatioPeriod,
  type RatioPoint,
  type SymbolInfo,
  type TimeframeId,
  type WorkspaceFile,
} from '@scalphelper/shared';
import { groupTitle, type RecordItem } from './alertEngine';
import type { AlertStore } from './alertStore';
import type { Lane, RunOptions } from './budget';
import { OiLimitError, type Pair, type Timed } from './candleCache';
import type { MarketStore } from './store';

const CANDLE_BARS = 499;
/** A new reading counts once it is the same on this many checks in a row. */
const CONFIRM_CHECKS = 2;
const MIN = 60_000;
/**
 * A coin without a reading for this long (two missed checks of one a minute: a fetch failing, or
 * no check at all) re-arms: the first reading after it is recorded, never alerted, since what
 * changed in the gap was not seen.
 */
const GAP_MS = 3 * MIN;

type TabRule = Extract<AlertRule, { kind: 'lean' | 'crowdFlip' }>;

interface Deps {
  workspace: { get(): WorkspaceFile };
  store: Pick<MarketStore, 'snapshot'>;
  symbols: { all(): SymbolInfo[] };
  funding: { samples(id: string): FundingSample[] };
  ratios: { series(id: string, kind: RatioKind, period: RatioPeriod, lane: Lane, options?: RunOptions): Promise<Timed<RatioPoint[]>> };
  candles: { candles(id: string, tf: TimeframeId, limit: number, lane: Lane): Promise<Timed<Candle[]>>; setExtraPins(owner: 'tabs', pairs: Pair[]): void };
  rules: Pick<AlertStore, 'rules' | 'cooldown' | 'cooldownsOf' | 'setCooldown'>;
  record(rule: AlertRule, items: RecordItem[], groupTitle?: string): unknown;
  now?(): number;
  log?(message: string): void;
}

/** Per rule and coin: the reading that counts, and a different one waiting for its second check. */
interface Confirm {
  current: string;
  pending?: { value: string; count: number };
  /** The last check with a reading. */
  seenAt: number;
}

const upper = (s: string) => s.toUpperCase();

/**
 * Lean change and crowded-side flip for the coins of the open tabs (current layout). Once a minute
 * the direction rows of the user's checklist are evaluated (only they vote, so condition rows and
 * their data are skipped) with data fetched in the `alerts` lane. A new reading must hold on two
 * checks in a row; entering LONG / SHORT (or a side) and flipping between them alerts, a move back
 * to neutral is logged silently. The first reading of a coin arms silently, and so does the first
 * after a gap; a reading that could not be fetched is no reading.
 */
export class TabAlerts {
  private readonly now: () => number;
  private readonly states = new Map<string, Map<string, Confirm>>();
  private readonly lastFired = new Map<string, number>();
  private tabs = new Set<string>();
  private pinned = '';
  private running = false;

  constructor(private readonly deps: Deps) {
    this.now = deps.now ?? Date.now;
  }

  async check(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      await this.run();
    } finally {
      this.running = false;
    }
  }

  private setPins(pairs: Pair[]): void {
    const signature = JSON.stringify(pairs);
    if (signature === this.pinned) return;
    this.pinned = signature;
    this.deps.candles.setExtraPins('tabs', pairs);
  }

  private async run(): Promise<void> {
    const rules = this.deps.rules.rules().filter((r): r is TabRule => (r.kind === 'lean' || r.kind === 'crowdFlip') && r.enabled);
    for (const id of [...this.states.keys()]) if (!rules.some((r) => r.id === id)) this.states.delete(id);
    if (rules.length === 0) {
      this.tabs = new Set();
      this.setPins([]);
      return;
    }
    const file = this.deps.workspace.get();
    const symbols = this.deps.symbols.all();
    const scope = scopeSymbols({ kind: 'tabs' }, symbols, file);
    const coins = 'ids' in scope ? scope.ids : [];
    this.tabs = new Set(coins);

    const saved = file.settings.checklist ?? defaultChecklist();
    const direction = saved.filter((r) => getCheck(r.defId)?.role === 'direction');
    const crowdDef = getCheck('crowdedSide')!;
    const crowdRow: ChecklistRow = saved.find((r) => r.defId === 'crowdedSide') ?? { id: 'crowdedSide', defId: 'crowdedSide', params: {} };
    const crowdParams = cleanParams(crowdDef, crowdRow.params);
    const wantsLean = rules.some((r) => r.kind === 'lean');
    const wantsCrowd = rules.some((r) => r.kind === 'crowdFlip');
    const needs = this.needsOf([...(wantsLean ? direction : []), ...(wantsCrowd ? [crowdRow] : [])]);
    const leanKeys = this.needsOf(direction).map(needKey);
    const tfs = needs.flatMap((n) => (n.kind === 'candles' ? [n.tf] : []));
    this.setPins(coins.flatMap((symbol) => tfs.map((interval) => ({ symbol, interval }))));

    const info = new Map(symbols.map((s) => [s.id, s]));
    const rows = new Map(this.deps.store.snapshot().map((r) => [r.id, r]));
    const datas = await Promise.all(coins.map((id) => this.load(id, needs, rows.get(id) ?? null, info.get(id) ?? null)));
    const now = this.now();

    for (const rule of rules) {
      const confirms = this.states.get(rule.id) ?? new Map<string, Confirm>();
      this.states.set(rule.id, confirms);
      for (const id of [...confirms.keys()]) if (!this.tabs.has(id)) confirms.delete(id);
      const items: RecordItem[] = [];
      coins.forEach((id, i) => {
        const data = datas[i]!;
        let value: string;
        let title: (from: string) => string;
        if (rule.kind === 'lean') {
          // A row that could not be fetched is no vote for "none": the reading is unknown.
          if (leanKeys.some((k) => data.reasons[k] !== undefined)) return;
          const lean = evaluateChecklist(direction, data).lean;
          value = lean.lean;
          title = (from) => `Lean ${upper(from)} → ${upper(lean.lean)} · ${lean.long} long · ${lean.short} short · ${lean.neutral} neutral`;
        } else {
          const crowd = crowdedSideOf(data, crowdParams);
          if ('na' in crowd) return;
          value = crowd.side;
          title = (from) => `Crowded side ${from} → ${crowd.side} · ${crowdDef.evaluate(data, crowdParams).text}`;
        }
        const from = this.confirm(confirms, id, value, now);
        if (from === null) return;
        const loud = rule.kind === 'lean' ? value === 'long' || value === 'short' : value === 'shorts' || value === 'longs';
        if (!loud) {
          items.push({ symbol: id, title: title(from), silent: true });
          return;
        }
        const cooldown = this.deps.rules.cooldown(rule.id, id);
        if (cooldown && now < cooldown.untilMs) return;
        this.deps.rules.setCooldown(rule.id, id, now + rule.cooldownMs);
        items.push({ symbol: id, title: title(from) });
      });
      if (items.length === 0) continue;
      const loud = items.filter((item) => !item.silent);
      if (loud.length > 0) this.lastFired.set(rule.id, now);
      this.deps.record(rule, items, loud.length > 1 ? groupTitle(rule.name, loud.map((item) => item.symbol)) : undefined);
    }
  }

  /** Returns the previous reading when `value` now counts as a change, else null. */
  private confirm(confirms: Map<string, Confirm>, id: string, value: string, now: number): string | null {
    const state = confirms.get(id);
    if (!state || now - state.seenAt >= GAP_MS) {
      confirms.set(id, { current: value, seenAt: now });
      return null;
    }
    state.seenAt = now;
    if (value === state.current) {
      delete state.pending;
      return null;
    }
    const count = state.pending?.value === value ? state.pending.count + 1 : 1;
    if (count < CONFIRM_CHECKS) {
      state.pending = { value, count };
      return null;
    }
    const from = state.current;
    confirms.set(id, { current: value, seenAt: now });
    return from;
  }

  /**
   * What the rows read, each once. The Funding trend row's 1m candles only add "volume rising" to
   * its text and never change a lean, so they are not fetched; OI and depth never occur here.
   */
  private needsOf(rows: ChecklistRow[]): Need[] {
    const out = new Map<string, Need>();
    for (const row of rows) {
      const def = getCheck(row.defId);
      if (!def) continue;
      for (const need of def.needs(cleanParams(def, row.params))) {
        if (need.kind === 'oi' || need.kind === 'depth') continue;
        if (def.id === 'fundingTrend' && need.kind === 'candles') continue;
        if (!out.has(needKey(need))) out.set(needKey(need), need);
      }
    }
    return [...out.values()];
  }

  private async load(id: string, needs: Need[], row: CheckData['row'], symbol: SymbolInfo | null): Promise<CheckData> {
    const data: CheckData = { candles: {}, oi: {}, row, symbol, rank: null, reasons: {}, ratios: {}, fundingHist: null, depth: null };
    const wanted = { wanted: () => this.tabs.has(id) };
    const why = (err: unknown) => (err instanceof OiLimitError ? 'waiting for Binance limit' : 'no data');
    await Promise.all(
      needs.map(async (need) => {
        try {
          if (need.kind === 'candles') data.candles[need.tf] = (await this.deps.candles.candles(id, need.tf, CANDLE_BARS, 'alerts')).data;
          else if (need.kind === 'ratio') data.ratios[ratioKey(need.ratio, need.period)] = (await this.deps.ratios.series(id, need.ratio, need.period, 'alerts', wanted)).data;
          else if (need.kind === 'fundingHist') data.fundingHist = this.deps.funding.samples(id);
        } catch (err) {
          data.reasons[needKey(need)] = why(err);
        }
      }),
    );
    return data;
  }

  status(): AlertStatus[] {
    const now = this.now();
    return this.deps.rules
      .rules()
      .filter((r) => r.kind === 'lean' || r.kind === 'crowdFlip')
      .map((r) => {
        const cooldowns = Object.entries(this.deps.rules.cooldownsOf(r.id))
          .filter(([, c]) => c.untilMs > now)
          .map(([symbol, c]) => ({ symbol, untilMs: c.untilMs }));
        const last = this.lastFired.get(r.id);
        return { ruleId: r.id, ...(last !== undefined ? { lastFiredAt: last } : {}), cooldowns };
      });
  }
}
