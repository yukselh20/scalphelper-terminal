import { legendGroups } from '../lib/legendLayout';
import type { LegendRow } from '../lib/paneEngine';

interface Props {
  rows: LegendRow[];
  /** The chart's panes, px from the top of the chart container; empty until the chart reports them. */
  boxes?: { top: number; height: number }[];
  /** Width of the right price scale, px. */
  axisWidth?: number;
  onToggle: (instanceId: string) => void;
  onSettings: (instanceId: string) => void;
  onRemove: (instanceId: string) => void;
  onMove: (instanceId: string, dir: -1 | 1) => void;
}

/**
 * One row per indicator: name, parameters, current values, and its controls (shown on hover).
 * Overlay rows sit at the top-left of the price pane, each sub-pane indicator's row in its own pane.
 */
export function Legend({ rows, boxes = [], axisWidth = 64, onToggle, onSettings, onRemove, onMove }: Props) {
  return (
    <>
      {legendGroups(rows, boxes, axisWidth).map((group) => (
        <ul
          key={group.paneIndex}
          className="legend"
          aria-label={group.paneIndex === 0 ? 'Indicators' : `Indicators of sub-pane ${group.paneIndex}`}
          style={{ top: `${group.top}px`, right: `${group.right}px`, ...(Number.isFinite(group.maxHeight) ? { maxHeight: `${group.maxHeight}px` } : {}) }}
        >
          {group.rows.map((row) => (
            <li key={row.instanceId} className={`legend-row${row.visible ? '' : ' hidden'}`}>
              <span className="legend-name">{row.label}</span>
              {row.unavailable && <span className="muted legend-note"> unavailable</span>}
              <span className="legend-values">
                {row.values.map((value, i) => (
                  <b key={i} style={{ color: value.color }}>
                    {value.text}
                  </b>
                ))}
              </span>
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
      ))}
    </>
  );
}
