import { cleanParams, defaultParams, getCheck, listChecks, type ChecklistRow } from '@scalphelper/shared';
import { useEffect, useState } from 'react';
import { newId } from '../stores/tabsStore';
import { ParamInputs, fromDraft, toDraft, type Draft } from './IndicatorSettings';

interface Props {
  rows: ChecklistRow[];
  onApply: (rows: ChecklistRow[]) => void;
  /** Back to the default rows. */
  onReset: () => void;
  onClose: () => void;
}

interface DraftRow {
  id: string;
  defId: string;
  /** Unknown rows keep their params untouched. */
  params: ChecklistRow['params'];
  draft: Draft;
}

const toDraftRow = (row: ChecklistRow): DraftRow => {
  const def = getCheck(row.defId);
  return { id: row.id, defId: row.defId, params: row.params, draft: def ? toDraft(def.inputs, cleanParams(def, row.params)) : {} };
};

/** The checklist's rows, each with its inputs; rows can be removed, moved and added. */
export function ChecklistSettings({ rows, onApply, onReset, onClose }: Props) {
  const [draft, setDraft] = useState<DraftRow[]>(() => rows.map(toDraftRow));

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const update = (index: number, key: string, value: string | boolean) =>
    setDraft((rows) => rows.map((r, i) => (i === index ? { ...r, draft: { ...r.draft, [key]: value } } : r)));
  const remove = (index: number) => setDraft((rows) => rows.filter((_, i) => i !== index));
  const move = (index: number, dir: -1 | 1) =>
    setDraft((rows) => {
      const to = index + dir;
      if (to < 0 || to >= rows.length) return rows;
      const next = [...rows];
      [next[index], next[to]] = [next[to]!, next[index]!];
      return next;
    });
  const add = (defId: string) => {
    const def = getCheck(defId);
    if (!def) return;
    setDraft((rows) => [...rows, toDraftRow({ id: newId(), defId, params: defaultParams(def) })]);
  };

  const apply = () => {
    onApply(
      draft.map((r) => {
        const def = getCheck(r.defId);
        return { id: r.id, defId: r.defId, params: def ? fromDraft(def.inputs, r.draft) : r.params };
      }),
    );
    onClose();
  };

  return (
    <div className="dialog-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <form
        role="dialog"
        aria-modal="true"
        aria-label="Checklist settings"
        className="dialog checklist-dialog"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          apply();
        }}
      >
        <h2>Checklist</h2>
        <div className="checklist-dialog-rows">
          {draft.map((r, index) => {
            const def = getCheck(r.defId);
            const label = def ? def.label(fromDraft(def.inputs, r.draft)) : `${r.defId} · unavailable`;
            return (
              <fieldset key={r.id} className="checklist-dialog-row">
                <legend>{label}</legend>
                {def && <ParamInputs inputs={def.inputs} draft={r.draft} onChange={(key, value) => update(index, key, value)} />}
                <div className="checklist-dialog-row-actions">
                  <button type="button" aria-label="Move up" title="Move up" disabled={index === 0} onClick={() => move(index, -1)}>
                    ↑
                  </button>
                  <button type="button" aria-label="Move down" title="Move down" disabled={index === draft.length - 1} onClick={() => move(index, 1)}>
                    ↓
                  </button>
                  <button type="button" onClick={() => remove(index)}>
                    Remove
                  </button>
                </div>
              </fieldset>
            );
          })}
        </div>
        <div className="dialog-field">
          <label htmlFor="checklist-add-row">Add row</label>
          <select id="checklist-add-row" value="" onChange={(e) => e.target.value && add(e.target.value)}>
            <option value="">Choose…</option>
            {listChecks().map((def) => (
              <option key={def.id} value={def.id}>
                {def.name}
              </option>
            ))}
          </select>
        </div>
        <div className="dialog-actions">
          <button
            type="button"
            onClick={() => {
              onReset();
              onClose();
            }}
          >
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
