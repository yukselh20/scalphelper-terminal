import { useNow } from '../lib/useNow';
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

export function StatusBar({ path }: { path: string }) {
  const backendUp = useStatusStore((s) => s.backendUp);
  const binance = useStatusStore((s) => s.binance);
  const now = new Date(useNow(1000));
  const { level, text } = connectionLabel(backendUp, binance);
  return (
    <footer className="statusbar">
      <span className={`dot ${level}`} aria-hidden="true" />
      <span role="status">{text}</span>
      <span className="statusbar-path muted">{path}</span>
      <span className="statusbar-clock">
        {pad(now.getHours())}:{pad(now.getMinutes())}:{pad(now.getSeconds())} {utcOffsetLabel(now.getTimezoneOffset())}
      </span>
    </footer>
  );
}
