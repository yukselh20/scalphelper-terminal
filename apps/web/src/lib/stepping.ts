import { ORDER_FREEZE_MS, PRELOAD_AHEAD } from '@scalphelper/shared';

interface Deps {
  /** Ids of the visible rows, in display order. */
  order(): string[];
  /** The active tab's coin. */
  activeId(): string;
  highlightId(): string | null;
  setHighlight(id: string | null): void;
  /** Loads a coin into the active tab. */
  load(id: string): void;
  /**
   * For a coin that is not in the order: where a step in `dir` goes, when the coin was in the list
   * a moment ago (null: no row that way). Undefined: it was not, so the step goes to the first row.
   */
  stepFromMissing?(id: string, dir: 1 | -1): string | null | undefined;
  /** The coin the server should warm next; null when there is none. */
  setPreloadTarget(id: string | null): void;
  /** Freezes / releases the display order of the list. */
  freeze(): void;
  release(): void;
  isFrozen(): boolean;
}

type Arrow = 'ArrowUp' | 'ArrowDown';

/**
 * Up / Down stepping through the list. A single press loads the neighbouring coin at once. While a
 * key is held, only the highlight moves and the coin under it loads on release, so a long run down
 * the list does not load every coin on the way. The list order is frozen while stepping, because
 * a list that re-sorts every second would make "next" unpredictable.
 */
export function createStepper(deps: Deps) {
  let releaseTimer: ReturnType<typeof setTimeout> | null = null;
  /** Direction of the key being held, once it has started repeating. */
  let held: -1 | 1 | null = null;

  const neighbour = (order: string[], id: string, dir: number): string | null => {
    const at = order.indexOf(id);
    return at === -1 ? null : (order[at + dir] ?? null);
  };

  const keepFrozen = () => {
    if (!deps.isFrozen()) deps.freeze();
    if (releaseTimer) clearTimeout(releaseTimer);
    releaseTimer = setTimeout(() => {
      releaseTimer = null;
      deps.release();
    }, ORDER_FREEZE_MS);
  };

  return {
    keyDown(key: Arrow, repeat: boolean): void {
      const dir = key === 'ArrowDown' ? 1 : -1;
      if (deps.order().length === 0) return;
      keepFrozen();
      const order = deps.order(); // the frozen order from here on
      const current = deps.highlightId() ?? deps.activeId();
      // A coin that is not in the list (filtered out, or from a URL) steps onto the first row,
      // unless it was just removed from it.
      const missing = order.includes(current) ? undefined : deps.stepFromMissing?.(current, dir);
      const target = order.includes(current) ? neighbour(order, current, dir) : missing === undefined ? order[0]! : missing;
      if (repeat) {
        held = dir;
        if (target) deps.setHighlight(target);
        return;
      }
      held = null;
      deps.setHighlight(null);
      if (!target) return;
      deps.load(target);
      deps.setPreloadTarget(neighbour(order, target, dir * PRELOAD_AHEAD));
    },
    keyUp(key: string): void {
      if (key !== 'ArrowUp' && key !== 'ArrowDown') return;
      const dir = held;
      const id = deps.highlightId();
      held = null;
      if (dir === null || id === null) return;
      deps.setHighlight(null);
      if (id !== deps.activeId()) deps.load(id);
      deps.setPreloadTarget(neighbour(deps.order(), id, dir * PRELOAD_AHEAD));
    },
    /** A row was clicked: the coin below it is the likely next one. */
    clicked(id: string): void {
      deps.setPreloadTarget(neighbour(deps.order(), id, PRELOAD_AHEAD));
    },
    dispose(): void {
      if (releaseTimer) clearTimeout(releaseTimer);
      releaseTimer = null;
    },
  };
}

export type Stepper = ReturnType<typeof createStepper>;
