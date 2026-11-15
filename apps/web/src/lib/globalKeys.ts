type KeyFacts = Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'altKey' | 'metaKey' | 'target'>;

/**
 * Whether an Up / Down key press should step through the watchlist. It does from anywhere in the
 * app (the charts are clicked constantly, so the list rarely has focus) except where the arrows
 * already mean something: while typing, inside an open dialog or menu, or with Ctrl / Alt / Meta.
 */
export function isOurArrowKey(event: KeyFacts, doc: Document): boolean {
  if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return false;
  if (event.ctrlKey || event.altKey || event.metaKey) return false;
  const target = event.target;
  if (target && typeof (target as Element).closest === 'function') {
    if ((target as Element).closest('input, textarea, select, [contenteditable=""], [contenteditable="true"]')) return false;
  }
  if (doc.querySelector('[role="dialog"], [role="menu"], [role="listbox"]')) return false;
  return true;
}

interface StepKeys {
  keyDown(key: 'ArrowUp' | 'ArrowDown', repeat: boolean): void;
  keyUp(key: string): void;
}

/**
 * One key listener for the whole window, so stepping works whatever was clicked last. A key that is
 * ours is `preventDefault`ed (the page and the list must not also scroll); any other is left alone.
 * Releases are always passed on: a key held on a chart may be released over an input.
 */
export function installGlobalStepping(win: Window, stepper: StepKeys): () => void {
  const onKeyDown = (event: KeyboardEvent) => {
    if (!isOurArrowKey(event, win.document)) return;
    event.preventDefault();
    stepper.keyDown(event.key as 'ArrowUp' | 'ArrowDown', event.repeat);
  };
  const onKeyUp = (event: KeyboardEvent) => stepper.keyUp(event.key);
  win.addEventListener('keydown', onKeyDown);
  win.addEventListener('keyup', onKeyUp);
  return () => {
    win.removeEventListener('keydown', onKeyDown);
    win.removeEventListener('keyup', onKeyUp);
  };
}
