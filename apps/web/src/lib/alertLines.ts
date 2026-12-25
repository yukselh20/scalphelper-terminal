import { formatValue, type AlertRule, type AxisFormat } from '@scalphelper/shared';

// Price alert lines on the charts: which lines a coin's price pane draws, and what a right-click
// or a drag on the pane does with them. No DOM here; ChartPane feeds it pointer positions.

export interface AlertLine {
  id: string;
  price: number;
  /** 'alert 0.01020 ↑': ↑ crosses up, ↓ crosses down. */
  label: string;
  /** The stop of an open journal trade; else a price alert. */
  kind?: 'stop';
}

/** Pointer distance, px, at which a line is under the pointer. */
const TOLERANCE_PX = 4;

/** The enabled price rules of `symbol`, as lines written in the coin's price format. */
export function linesFor(symbol: string, rules: AlertRule[], format: AxisFormat): AlertLine[] {
  const lines: AlertLine[] = [];
  for (const rule of rules) {
    if (rule.kind !== 'price' || !rule.enabled || rule.scope.kind !== 'coin' || rule.scope.symbol !== symbol) continue;
    lines.push({ id: rule.id, price: rule.params.level, label: `alert ${formatValue(format, rule.params.level)} ${rule.params.direction === 'up' ? '↑' : '↓'}` });
  }
  return lines;
}

/** The line nearest to `y` within the tolerance, or null. */
export function hitLine(y: number, lines: AlertLine[], yOf: (price: number) => number | null, tolerancePx = TOLERANCE_PX): string | null {
  let best: { id: string; distance: number } | null = null;
  for (const line of lines) {
    const ly = yOf(line.price);
    if (ly === null) continue;
    const distance = Math.abs(ly - y);
    if (distance <= tolerancePx && (!best || distance < best.distance)) best = { id: line.id, distance };
  }
  return best?.id ?? null;
}

/** A level at or above the price is crossed going up; below it, going down. */
export function directionFor(level: number, price: number): 'up' | 'down' {
  return level >= price ? 'up' : 'down';
}

/** The price on the coin's price step (0.0101987 → 0.0102 at 5 decimals). */
export function roundToFormat(price: number, format: AxisFormat): number {
  if (format.type !== 'price') return price;
  return Number((Math.round(price / format.minMove) * format.minMove).toFixed(format.precision));
}

export type AlertMenuItem = { kind: 'create'; price: number; text: string } | { kind: 'remove'; id: string; text: string };

export interface GestureDeps {
  /** The coin the pane shows, or null while none is loaded. */
  symbol(): string | null;
  format(): AxisFormat;
  lastPrice(): number | null;
  /** The lines drawn now, a dragged one at its dragged price. */
  lines(): AlertLine[];
  rule(id: string): AlertRule | undefined;
  yOf(price: number): number | null;
  priceAt(y: number): number | null;
  /** Draws a line at `price` while it is dragged; null puts it back at its rule's level. */
  preview(id: string, price: number | null): void;
  api: {
    createAlert(rule: unknown): Promise<AlertRule>;
    updateAlert(id: string, rule: unknown): Promise<AlertRule>;
    deleteAlert(id: string): Promise<unknown>;
    askPermission(): Promise<void>;
  };
  /** Reads the rules again, so the lines follow at once (the server also tells every window). */
  refresh(): Promise<void>;
  toast(text: string): void;
}

const reason = (err: unknown) => (err instanceof Error ? err.message : String(err));

/**
 * Right-click and drag on a price pane. `y` is px from the top of the price pane. A drag moves
 * the line only on screen; the rule is sent once, on release.
 */
export function createAlertGestures(deps: GestureDeps) {
  /** `symbol`: the pane's coin at the press; a release over another coin sends nothing. */
  let drag: { id: string; price: number | null; symbol: string | null } | null = null;
  const lineAt = (y: number) => hitLine(y, deps.lines(), deps.yOf);
  const refresh = () => deps.refresh().catch(() => {});

  return {
    /** What a right-click at `y` offers, or null when nothing can be offered there. */
    menuAt(y: number): AlertMenuItem | null {
      const id = lineAt(y);
      if (id) return { kind: 'remove', id, text: 'Remove alert' };
      const raw = deps.priceAt(y);
      if (deps.symbol() === null || raw === null || !(raw > 0)) return null;
      const price = roundToFormat(raw, deps.format());
      if (!(price > 0)) return null;
      return { kind: 'create', price, text: `Alert at ${formatValue(deps.format(), price)}` };
    },

    async run(item: AlertMenuItem): Promise<void> {
      if (item.kind === 'remove') {
        try {
          await deps.api.deleteAlert(item.id);
          await refresh();
        } catch (err) {
          deps.toast(`Alert not removed: ${reason(err)}`);
        }
        return;
      }
      const symbol = deps.symbol();
      if (symbol === null) return;
      const last = deps.lastPrice();
      try {
        await deps.api.createAlert({ kind: 'price', scope: { kind: 'coin', symbol }, params: { level: item.price, direction: last === null ? 'up' : directionFor(item.price, last), repeat: false } });
      } catch (err) {
        deps.toast(`Alert not created: ${reason(err)}`);
        return;
      }
      await deps.api.askPermission().catch(() => {});
      await refresh();
    },

    /** A line is under the pointer (the pane shows the resize cursor). */
    near(y: number): boolean {
      return lineAt(y) !== null;
    },

    /** Starts a drag when a line is under the pointer; true means the press is the drag's. */
    down(y: number): boolean {
      const id = lineAt(y);
      if (!id) return false;
      drag = { id, price: null, symbol: deps.symbol() };
      return true;
    },

    move(y: number): void {
      if (!drag) return;
      const price = deps.priceAt(y);
      if (price === null || !(price > 0)) return;
      drag.price = roundToFormat(price, deps.format());
      deps.preview(drag.id, drag.price);
    },

    /** Sends the new level; a refused one puts the line back and says why. */
    async up(): Promise<void> {
      const ended = drag;
      drag = null;
      if (!ended || ended.price === null) return;
      const rule = deps.rule(ended.id);
      if (!rule || rule.kind !== 'price' || ended.price === rule.params.level || deps.symbol() !== ended.symbol) {
        deps.preview(ended.id, null);
        return;
      }
      const last = deps.lastPrice();
      const params = { ...rule.params, level: ended.price, direction: last === null ? rule.params.direction : directionFor(ended.price, last) };
      try {
        await deps.api.updateAlert(rule.id, { ...rule, params });
        await refresh();
      } catch (err) {
        deps.toast(`Alert not moved: ${reason(err)}`);
      }
      deps.preview(ended.id, null);
    },

    dragging(): boolean {
      return drag !== null;
    },
  };
}

export type AlertGestures = ReturnType<typeof createAlertGestures>;
