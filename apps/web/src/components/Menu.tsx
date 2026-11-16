import { useEffect, useRef, useState, type ReactNode } from 'react';

interface Props {
  /** What the button shows. */
  label: ReactNode;
  ariaLabel: string;
  items: { id: string; label: string; disabled?: boolean }[];
  activeId?: string;
  onPick: (id: string) => void;
  className?: string;
}

/**
 * A small drop-down. Used instead of <select> so that the control never keeps the arrow keys once
 * a choice is made: while it is open the arrows move inside it (and the global Up/Down stepping
 * stands back, see globalKeys); once it closes, focus is back on a plain button.
 */
export function Menu({ label, ariaLabel, items, activeId, onPick, className }: Props) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const close = (refocus: boolean) => {
    setOpen(false);
    if (refocus) buttonRef.current?.focus();
  };

  useEffect(() => {
    if (!open) return;
    const onMouseDown = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        close(true);
        return;
      }
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
      event.preventDefault();
      const options = [...(listRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)') ?? [])];
      if (options.length === 0) return;
      const at = options.indexOf(document.activeElement as HTMLButtonElement);
      const next = event.key === 'ArrowDown' ? (at + 1) % options.length : (at <= 0 ? options.length : at) - 1;
      options[next]!.focus();
    };
    document.addEventListener('mousedown', onMouseDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  return (
    <div ref={rootRef} className={`menu${className ? ` ${className}` : ''}`}>
      <button ref={buttonRef} type="button" className="menu-button" aria-label={ariaLabel} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        {label}
      </button>
      {open && (
        <div ref={listRef} role="menu" aria-label={ariaLabel} className="menu-list">
          {items.map((item) => (
            <button
              key={item.id}
              type="button"
              role="menuitem"
              disabled={item.disabled}
              aria-current={item.id === activeId ? 'true' : undefined}
              className={item.id === activeId ? 'active' : ''}
              onClick={() => {
                close(true);
                onPick(item.id);
              }}
            >
              {item.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
