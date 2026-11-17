interface Props {
  label: string;
  /** Short side names: 'B' / 'A' for the order book, 'L' / 'S' for positioning. */
  left: string;
  right: string;
  /** Left side's share in percent; null draws an empty track of the same size. */
  leftPct: number | null;
  /** Shown after the bar, e.g. the band '±1 %' or the span '1h'. */
  note?: string;
  title?: string;
  /** The data is old: the bar is dimmed. */
  dim?: boolean;
}

const round1 = (value: number) => Math.round(value * 10) / 10;

/** One two-sided bar of the Market Overview card. Fixed size, so nothing moves when data arrives. */
export function RatioBar({ label, left, right, leftPct, note, title, dim }: Props) {
  const shown = leftPct === null || !Number.isFinite(leftPct) ? null : round1(Math.min(100, Math.max(0, leftPct)));
  const rightPct = shown === null ? null : round1(100 - shown);
  return (
    <div className={dim ? 'ratio-bar dim' : 'ratio-bar'} role="group" aria-label={label} title={title}>
      <span className="ratio-bar-label">{label}</span>
      <span className="ratio-bar-left">
        {left} {shown === null ? '–' : `${shown.toFixed(1)} %`}
      </span>
      <span className="ratio-bar-track">{shown !== null && <span className="ratio-bar-fill" style={{ width: `${shown}%` }} />}</span>
      <span className="ratio-bar-right">
        {rightPct === null ? '–' : `${rightPct.toFixed(1)} %`} {right}{' '}
      </span>
      <span className="ratio-bar-note muted">{note ?? ''}</span>
    </div>
  );
}
