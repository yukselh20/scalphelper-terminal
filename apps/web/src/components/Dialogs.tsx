import { useEffect, useId, useState, type ReactNode } from 'react';

/** Escape closes, a click on the backdrop closes; role="dialog" keeps the arrow keys from stepping. */
function DialogFrame({ title, onClose, children }: { title: string; onClose(): void; children(titleId: string): ReactNode }) {
  const titleId = useId();
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [onClose]);
  return (
    <div className="dialog-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div role="dialog" aria-modal="true" aria-labelledby={titleId} className="dialog">
        {children(titleId)}
      </div>
    </div>
  );
}

/** Asks for a name. The caller checks it and passes back an error sentence, or closes the dialog. */
export function PromptDialog({ title, label = 'Name', initial = '', error, onSubmit, onClose }: { title: string; label?: string; initial?: string; error?: string | null; onSubmit(value: string): void; onClose(): void }) {
  const [value, setValue] = useState(initial);
  return (
    <DialogFrame title={title} onClose={onClose}>
      {(titleId) => (
        <form
          className="dialog-form"
          onSubmit={(e) => {
            e.preventDefault();
            onSubmit(value);
          }}
        >
          <h2 id={titleId}>{title}</h2>
          <input type="text" aria-label={label} autoFocus value={value} onChange={(e) => setValue(e.target.value)} onFocus={(e) => e.target.select()} />
          {error && (
            <p role="alert" className="dialog-error">
              {error}
            </p>
          )}
          <div className="dialog-actions">
            <span className="spacer" />
            <button type="button" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className="primary">
              OK
            </button>
          </div>
        </form>
      )}
    </DialogFrame>
  );
}

export function ConfirmDialog({ title, body, confirmLabel, onConfirm, onClose }: { title: string; body: string; confirmLabel: string; onConfirm(): void; onClose(): void }) {
  return (
    <DialogFrame title={title} onClose={onClose}>
      {(titleId) => (
        <>
          <h2 id={titleId}>{title}</h2>
          <p>{body}</p>
          <div className="dialog-actions">
            <span className="spacer" />
            <button type="button" onClick={onClose}>
              Cancel
            </button>
            <button type="button" className="primary" autoFocus onClick={onConfirm}>
              {confirmLabel}
            </button>
          </div>
        </>
      )}
    </DialogFrame>
  );
}
