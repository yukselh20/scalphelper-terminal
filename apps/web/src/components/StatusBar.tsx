import type { Health } from '@scalphelper/shared';
import { useNow } from '../lib/useNow';
import { switchTiming, type CaseSummary, type SwitchCase } from '../lib/switchTiming';
import { useStatusStore } from '../stores/statusStore';

const pad = (n: number) => String(n).padStart(2, '0');

export function utcOffsetLabel(offsetMinutes: number): string {
  // Date#getTimezoneOffset is positive west of UTC, so flip the sign.
  const total = -offsetMinutes;
  const sign = total < 0 ? '-' : '+';
  const hours = Math.floor(Math.abs(total) / 60);
  const minutes = Math.abs(total) % 60;
  return `UTC${sign}${hours}${minutes ? `:${pad(minutes)}` : ''}`;
}

export function connectionLabel(backendUp: boolean | null, binance: 'up' | 'reconnecting'): { level: 'ok' | 'warn' | 'bad'; text: string } {
  if (backendUp === null) return { level: 'warn', text: 'Connecting to backend…' };
  if (!backendUp) return { level: 'bad', text: 'Backend offline. Showing the last data received; retrying.' };
  if (binance !== 'up') return { level: 'warn', text: 'Reconnecting to Binance…' };
  return { level: 'ok', text: 'Live' };
}

/** How much of Binance's request weight is used, and a warning when the background OI sweep has had to slow down. */
export function budgetLabel(health: Health | null): { level: 'ok' | 'warn'; text: string } | null {
  if (!health?.weight || !health.sweep) return null;
  const percent = Math.round((health.weight.used / health.weight.limit) * 100);
  const slowed = health.sweep.actualSec > health.sweep.targetSec * 1.5;
  return slowed ? { level: 'warn', text: `weight ${percent}% · OI sweep slowed to ${Math.round(health.sweep.actualSec)} s` } : { level: 'ok', text: `weight ${percent}%` };
}

/** Switch timings per case as last / median / 95th percentile (shown with ?perf=1). */
export function perfLabel(summary: Record<SwitchCase, CaseSummary | null>): string {
  const parts = (['cached', 'tab', 'uncached'] as const).flatMap((kind) => {
    const s = summary[kind];
    return s ? [`${kind} ${Math.round(s.last)} / ${Math.round(s.median)} / ${Math.round(s.p95)} ms (n=${s.n})`] : [];
  });
  return parts.length > 0 ? parts.join(' · ') : 'no switches measured yet';
}

export const perfEnabled = (search: string) => new URLSearchParams(search).get('perf') === '1';

export function StatusBar({ path }: { path: string }) {
  const backendUp = useStatusStore((s) => s.backendUp);
  const binance = useStatusStore((s) => s.binance);
  const health = useStatusStore((s) => s.health);
  const workspaceNote = useStatusStore((s) => s.workspaceNote);
  const now = new Date(useNow(1000));
  const { level, text } = connectionLabel(backendUp, binance);
  const budget = budgetLabel(health);
  const perf = perfEnabled(window.location.search);
  return (
    <footer className="statusbar">
      <span className={`dot ${level}`} aria-hidden="true" />
      <span role="status">{text}</span>
      {budget && <span className={`statusbar-budget ${budget.level}`}>{budget.text}</span>}
      {workspaceNote && <span className="statusbar-note warn">{workspaceNote}</span>}
      {perf && <span className="statusbar-perf">{perfLabel(switchTiming.summary())}</span>}
      <span className="statusbar-path muted">{path}</span>
      {/* Required by the chart library's licence (see THIRD-PARTY-NOTICES.md); replaces the logo on the charts. */}
      <a className="statusbar-attribution muted" href="https://www.tradingview.com/" target="_blank" rel="noopener noreferrer">
        Charts by TradingView
      </a>
      {/* CoinGecko's attribution terms for the free API (see THIRD-PARTY-NOTICES.md). */}
      <a className="statusbar-attribution muted" href="https://www.coingecko.com/" target="_blank" rel="noopener noreferrer">
        Data: CoinGecko
      </a>
      <span className="statusbar-clock">
        {pad(now.getHours())}:{pad(now.getMinutes())}:{pad(now.getSeconds())} {utcOffsetLabel(now.getTimezoneOffset())}
      </span>
    </footer>
  );
}
