import { SOURCES, cleanParams, defaultParams, type IndicatorDef, type Params } from '@scalphelper/shared';
import { useEffect, useId, useState } from 'react';

interface Props {
  def: IndicatorDef;
  params: Params;
  onApply: (params: Params) => void;
  onClose: () => void;
}

/** Settings of one indicator instance, generated from the definition's inputs. */
export function IndicatorSettings({ def, params, onApply, onClose }: Props) {
  const formId = useId();
  // Numbers are kept as typed text so a field can be empty while it is being edited.
  const toDraft = (values: Params) => Object.fromEntries(def.inputs.map((input) => [input.key, values[input.key] ?? input.default])) as Record<string, string | number | boolean>;
  const [draft, setDraft] = useState(() => toDraft(cleanParams(def, params)));

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const set = (key: string, value: string | boolean) => setDraft((d) => ({ ...d, [key]: value }));

  const apply = () => {
    const raw: Params = {};
    for (const input of def.inputs) {
      const value = draft[input.key];
      if (input.type === 'int' || input.type === 'float') {
        // An empty or unreadable field becomes NaN, which cleanParams replaces with the default.
        raw[input.key] = value === '' ? Number.NaN : Number(value);
      } else {
        raw[input.key] = value as string | boolean;
      }
    }
    onApply(cleanParams(def, raw));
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
        {def.inputs.map((input) => {
          const id = `${formId}-${input.key}`;
          return (
            <div key={input.key} className="dialog-field">
              <label htmlFor={id}>{input.label}</label>
              {input.type === 'bool' ? (
                <input id={id} type="checkbox" checked={Boolean(draft[input.key])} onChange={(e) => set(input.key, e.target.checked)} />
              ) : input.type === 'source' ? (
                <select id={id} value={String(draft[input.key])} onChange={(e) => set(input.key, e.target.value)}>
                  {SOURCES.map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </select>
              ) : input.type === 'tf' ? null /* Task 7 renders timeframe inputs */ : (
                <input
                  id={id}
                  type="number"
                  inputMode="decimal"
                  min={input.min}
                  max={input.max}
                  step={input.step ?? (input.type === 'int' ? 1 : 'any')}
                  value={String(draft[input.key])}
                  onChange={(e) => set(input.key, e.target.value)}
                />
              )}
            </div>
          );
        })}
        <div className="dialog-actions">
          <button type="button" onClick={() => setDraft(toDraft(defaultParams(def)))}>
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
