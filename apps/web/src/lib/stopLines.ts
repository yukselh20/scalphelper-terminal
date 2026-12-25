import { formatValue, lastStop, type AxisFormat, type TradeView } from '@scalphelper/shared';
import { hitLine, roundToFormat, type AlertLine } from './alertLines';
import { isRunning } from './journalText';

// The stops of open journal trades on the charts, and dragging one to tighten it. No DOM here;
// ChartPane feeds it pointer positions. The server decides whether a stop may go there.

const PREFIX = 'stop:';

/** The last stop set of each open trade on `symbol`, real and paper. */
export const stopLinesFor = (symbol: string, trades: TradeView[], format: AxisFormat): AlertLine[] =>
  trades
    .filter((trade) => trade.symbol === symbol && isRunning(trade))
    .map((trade) => ({ id: `${PREFIX}${trade.id}`, price: lastStop(trade), label: `${trade.mode} ${trade.side} stop ${formatValue(format, lastStop(trade))}`, kind: 'stop' }));

export interface StopDragDeps {
  /** The coin the pane shows, or null while none is loaded. */
  symbol(): string | null;
  format(): AxisFormat;
  /** The stop lines drawn now. */
  lines(): AlertLine[];
  yOf(price: number): number | null;
  priceAt(y: number): number | null;
  /** Draws a trade's stop at `price` while it is dragged; null puts it back. */
  preview(tradeId: string, price: number | null): void;
  /** Resolves once the moved stop is in the journal store; rejects with the server's reason. */
  moveStop(tradeId: string, stop: number): Promise<unknown>;
  toast(text: string): void;
}

/** A drag moves the line only on screen; the stop is sent once, on release. */
export function createStopDrag(deps: StopDragDeps) {
  /** `from`: the price at the press. `symbol`: a release over another coin sends nothing. */
  let drag: { tradeId: string; from: number; price: number; symbol: string | null } | null = null;
  const lineAt = (y: number) => {
    const id = hitLine(y, deps.lines(), deps.yOf);
    return deps.lines().find((line) => line.id === id) ?? null;
  };
  return {
    near: (y: number) => lineAt(y) !== null,
    dragging: () => drag !== null,

    /** Starts a drag when a stop is under the pointer; true means the press is the drag's. */
    down(y: number): boolean {
      const line = lineAt(y);
      if (!line) return false;
      drag = { tradeId: line.id.slice(PREFIX.length), from: line.price, price: line.price, symbol: deps.symbol() };
      return true;
    },

    move(y: number): void {
      const price = deps.priceAt(y);
      if (!drag || price === null || !(price > 0)) return;
      drag.price = roundToFormat(price, deps.format());
      deps.preview(drag.tradeId, drag.price);
    },

    async up(): Promise<void> {
      const ended = drag;
      drag = null;
      if (!ended) return;
      if (ended.price !== ended.from && deps.symbol() === ended.symbol) {
        try {
          await deps.moveStop(ended.tradeId, ended.price);
        } catch (err) {
          deps.toast(`Stop not moved: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      deps.preview(ended.tradeId, null);
    },
  };
}

export type StopDrag = ReturnType<typeof createStopDrag>;
