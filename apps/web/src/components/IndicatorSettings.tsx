import { SOURCES, cleanParams, defaultParams, divDefaultFor, timeframeLabel, timeframeMs, type IndicatorDef, type InputSpec, type Params, type TimeframeId } from '@scalphelper/shared';
import { Fragment, useEffect, useId, useState } from 'react';

interface Props {
  def: IndicatorDef;
  params: Params;
  /** The pane's timeframe, for the divergence delay text. */
  tf?: TimeframeId;
  onApply: (params: Params) => void;
  onClose: () => void;
}

const UNITS: [ms: number, name: string][] = [
  [86_400_000, 'day'],
  [3_600_000, 'hour'],
  [60_000, 'minute'],
];

/** 'on 4h: 8 hours after the pivot bar closes': how long after the pivot a mark can appear. */
export function confirmDelayText(right: number, tf: TimeframeId): string {
  const ms = right * timeframeMs(tf);
  const [unit, name] = UNITS.find(([u]) => ms % u === 0) ?? UNITS[UNITS.length - 1]!;
  const count = Math.round(ms / unit);
  return `on ${timeframeLabel(tf)}: ${count} ${name}${count === 1 ? '' : 's'} after the pivot bar closes`;
}

/** The whole number of bars a typed value will be applied as, or null while the field is unreadable. */
function typedBars(input: InputSpec, value: unknown): number | null {
  if (input.type !== 'int' || value === '' || value === undefined) return null;
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  return Math.min(input.max ?? Infinity, Math.max(input.min ?? 1, Math.round(n)));
}

/** Field values while editing. Numbers are kept as typed text so a field can be empty. */
export type Draft = Record<string, string | number | boolean>;

export function toDraft(inputs: InputSpec[], values: Params): Draft {
  return Object.fromEntries(inputs.map((input) => [input.key, values[input.key] ?? input.default]));
}

/** Params from the fields, cleaned: out-of-range numbers are clamped, empty ones get the default. */
export function fromDraft(inputs: InputSpec[], draft: Draft): Params {
  const raw: Params = {};
  for (const input of inputs) {
    const value = draft[input.key];
    if (input.type === 'int' || input.type === 'float') {
      // An empty or unreadable field becomes NaN, which cleanParams replaces with the default.
      raw[input.key] = value === '' ? Number.NaN : Number(value);
    } else if (value !== undefined) {
      raw[input.key] = value as string | boolean;
    }
  }
  return cleanParams({ inputs }, raw);
}

/**
 * The fields of a definition's inputs: shared by the indicator and checklist settings dialogs.
 * Inputs with a group are put under its heading.
 */
export function ParamInputs({ inputs, draft, onChange, tf }: { inputs: InputSpec[]; draft: Draft; onChange: (key: string, value: string | boolean) => void; tf?: TimeframeId }) {
  const formId = useId();
  return (
    <>
      {inputs.map((input, index) => {
        const id = `${formId}-${input.key}`;
        const group = input.group && input.group !== inputs[index - 1]?.group ? input.group : null;
        const bars = tf && input.key === 'divRight' ? typedBars(input, draft[input.key]) : null;
        return (
          <Fragment key={input.key}>
            {group && <h3 className="dialog-group">{group}</h3>}
            <div className="dialog-field">
              <label htmlFor={id}>{input.label}</label>
              {input.type === 'bool' ? (
                <input id={id} type="checkbox" checked={Boolean(draft[input.key])} onChange={(e) => onChange(input.key, e.target.checked)} />
              ) : input.type === 'source' ? (
                <select id={id} value={String(draft[input.key])} onChange={(e) => onChange(input.key, e.target.value)}>
                  {SOURCES.map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </select>
              ) : input.type === 'tf' ? (
                <select id={id} value={String(draft[input.key])} onChange={(e) => onChange(input.key, e.target.value)}>
                  {input.options.map((option) => (
                    <option key={option} value={option}>
                      {timeframeLabel(option)}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  id={id}
                  type="number"
                  inputMode="decimal"
                  min={input.min}
                  max={input.max}
                  step={input.step ?? (input.type === 'int' ? 1 : 'any')}
                  value={String(draft[input.key])}
                  onChange={(e) => onChange(input.key, e.target.value)}
                />
              )}
            </div>
            {bars !== null && tf && <p className="dialog-help">{confirmDelayText(bars, tf)}</p>}
          </Fragment>
        );
      })}
    </>
  );
}

/** The definition's defaults, with divergence marks as a new indicator on this timeframe gets them. */
function resetParams(def: IndicatorDef, tf: TimeframeId | undefined): Params {
  const params = { ...defaultParams(def) };
  if (tf && 'div' in params) params.div = divDefaultFor(tf);
  return params;
}

/** Settings of one indicator instance, generated from the definition's inputs. */
export function IndicatorSettings({ def, params, tf, onApply, onClose }: Props) {
  const [draft, setDraft] = useState(() => toDraft(def.inputs, cleanParams(def, params)));

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const set = (key: string, value: string | boolean) => setDraft((d) => ({ ...d, [key]: value }));

  const apply = () => {
    onApply(fromDraft(def.inputs, draft));
    onClose();
  };

  return (
    <div className="dialog-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <form
        role="dialog"
        aria-modal="true"
        aria-label={`${def.name} settings`}
        className="dialog"
        // Out-of-range values are clamped on Apply rather than refused by the browser.
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          apply();
        }}
      >
        <h2>{def.name}</h2>
        <ParamInputs inputs={def.inputs} draft={draft} onChange={set} tf={tf} />
        <div className="dialog-actions">
          <button type="button" onClick={() => setDraft(toDraft(def.inputs, resetParams(def, tf)))}>
            Reset to defaults
          </button>
          <span className="spacer" />
          <button type="button" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="primary">
            Apply
          </button>
        </div>
      </form>
    </div>
  );
}
