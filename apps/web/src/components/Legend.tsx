import type { LegendRow } from '../lib/paneEngine';

interface Props {
  rows: LegendRow[];
  onToggle: (instanceId: string) => void;
  onSettings: (instanceId: string) => void;
  onRemove: (instanceId: string) => void;
  onMove: (instanceId: string, dir: -1 | 1) => void;
}

/** One row per indicator: name, parameters, current values, and its controls (shown on hover). */
export function Legend({ rows, onToggle, onSettings, onRemove, onMove }: Props) {
  return (
    <ul className="legend" aria-label="Indicators">
      {rows.map((row) => (
        <li key={row.instanceId} className={`legend-row${row.visible ? '' : ' hidden'}`}>
          <span className="legend-name">{row.label}</span>
          {row.unavailable && <span className="muted"> unavailable</span>}
          {row.values.map((value, i) => (
            <b key={i} style={{ color: value.color }}>
              {value.text}
            </b>
          ))}
          <span className="legend-controls">
            {!row.unavailable && (
              <button type="button" aria-label={`${row.visible ? 'Hide' : 'Show'} ${row.label}`} title={row.visible ? 'Hide' : 'Show'} onClick={() => onToggle(row.instanceId)}>
                {row.visible ? '◉' : '○'}
              </button>
            )}
            {!row.unavailable && row.hasInputs && (
              <button type="button" aria-label={`Settings for ${row.label}`} title="Settings" onClick={() => onSettings(row.instanceId)}>
                ⚙
              </button>
            )}
            {!row.unavailable && row.placement === 'pane' && (
              <>
                <button type="button" aria-label={`Move ${row.label} up`} title="Move up" onClick={() => onMove(row.instanceId, -1)}>
                  ↑
                </button>
                <button type="button" aria-label={`Move ${row.label} down`} title="Move down" onClick={() => onMove(row.instanceId, 1)}>
                  ↓
                </button>
              </>
            )}
            <button type="button" aria-label={`Remove ${row.label}`} title="Remove" onClick={() => onRemove(row.instanceId)}>
              ✕
            </button>
          </span>
        </li>
      ))}
    </ul>
  );
}
