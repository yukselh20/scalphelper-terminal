import { formatCompact, formatPrice, toBinanceSymbol, type AlertCondition, type AlertKind, type AlertRule, type AlertScope, type SymbolInfo, type SymbolList } from '@scalphelper/shared';

export const KIND_LABELS: Record<AlertKind, string> = {
  setup: 'Setup',
  price: 'Price',
  oiChange: 'OI change',
  fundingLevel: 'Funding',
  fundingTrend: 'Funding trend',
  lean: 'Lean change',
  crowdFlip: 'Crowded side flip',
};

const MARKETS = { crypto: 'Crypto', tradfi: 'TradFi', all: 'All' } as const;
export const marketLabel = (market: keyof typeof MARKETS) => MARKETS[market];

/** '4h', '1h 30m', '15m'. */
export function durationText(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h === 0) return `${m}m`;
  return m === 0 ? `${h}h` : `${h}h ${m}m`;
}

/** 'Crypto', 'HUMAUSDT', 'Signals', 'Open tabs'. */
export function scopeText(scope: AlertScope, lists: SymbolList[]): string {
  switch (scope.kind) {
    case 'coin':
      return toBinanceSymbol(scope.symbol);
    case 'market':
      return marketLabel(scope.market);
    case 'list':
      return lists.find((l) => l.id === scope.listId)?.name ?? 'list removed';
    case 'tabs':
      return 'Open tabs';
  }
}

const pct = (n: number) => `${n < 0 ? '−' : ''}${Math.abs(n)} %`;

/** One line of a rule's inputs, e.g. 'rise ≥ 5 % / 15m · cd 1h'. */
export function ruleSummary(rule: AlertRule, symbols: Record<string, SymbolInfo>): string {
  const cd = `cd ${durationText(rule.cooldownMs)}`;
  switch (rule.kind) {
    case 'setup': {
      const p = rule.params;
      const vol = p.minVolUsd > 0 ? `vol #${p.maxRank} / $${formatCompact(p.minVolUsd)}` : `vol #${p.maxRank}`;
      return `top ${p.topN} · ${vol} · ${p.divTf} div · ${cd}`;
    }
    case 'price': {
      const p = rule.params;
      const decimals = rule.scope.kind === 'coin' ? (symbols[rule.scope.symbol]?.priceDecimals ?? 5) : 5;
      return `${p.direction === 'up' ? '↑' : '↓'} ${formatPrice(p.level, decimals)} · ${p.repeat ? `repeat · ${cd}` : 'one-shot'}`;
    }
    case 'oiChange': {
      const p = rule.params;
      return `${p.direction} ≥ ${p.thresholdPct} % / ${p.windowMin}m · ${cd}`;
    }
    case 'fundingLevel': {
      const p = rule.params;
      return `${p.comparison === 'atOrBelow' ? '≤' : '≥'} ${pct(p.per8hPct)} / 8h · ${cd}`;
    }
    case 'fundingTrend': {
      const p = rule.params;
      return `${p.direction} · ${p.window}m · ≥ ${p.minMove} % / 8h${p.requireVolume ? ' · volume rising' : ''} · ${cd}`;
    }
    case 'lean':
    case 'crowdFlip':
      return cd;
  }
}

const pad = (n: number) => String(n).padStart(2, '0');
/** '14:32', local time. */
export const clockText = (t: number) => {
  const d = new Date(t);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

/** scalphelper-alerts-2026-11-17.json, by the local date. */
export function alertsExportFileName(now: Date): string {
  return `scalphelper-alerts-${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}.json`;
}

/**
 * A setup entry in one line, e.g. 'Long setup · BREVUSDT · +95.8 % · #7 vol · 47.8 % long · RSI div 4h':
 * its title, then the gain, volume rank, long share and divergence read from its conditions. A part
 * whose condition is missing or reads otherwise is left out.
 */
export function setupSummary(title: string, conditions: AlertCondition[]): string {
  const find = (test: (label: string) => boolean) => conditions.find((c) => test(c.label));
  const parts = [title];
  const gain = find((l) => l === 'Top gainer' || l === 'Top loser')?.text.split(' · ').at(-1);
  if (gain && /%$/.test(gain)) parts.push(gain);
  const vol = find((l) => l === 'Volume')?.text.match(/^#\d+/)?.[0];
  if (vol) parts.push(`${vol} vol`);
  const long = find((l) => l === 'Shorts majority' || l === 'Longs majority')?.text.match(/^\d+(?:\.\d+)? % long/)?.[0];
  if (long) parts.push(long);
  const div = find((l) => l.startsWith('Divergence '));
  const osc = div?.held === true ? div.text.match(/^(Stoch RSI|RSI) /)?.[1] : undefined;
  if (div && osc) parts.push(`${osc} div ${div.label.slice('Divergence '.length)}`);
  return parts.join(' · ');
}
