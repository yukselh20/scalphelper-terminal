import type { Candle } from '../types';
import type { Source } from './math';

export type Params = Record<string, number | string | boolean>;

export type InputSpec =
  | { key: string; label: string; type: 'int' | 'float'; default: number; min?: number; max?: number; step?: number }
  | { key: string; label: string; type: 'source'; default: Source }
  | { key: string; label: string; type: 'bool'; default: boolean };

export interface PlotSpec {
  key: string;
  label: string;
  kind: 'line' | 'histogram';
  color: string;
  width?: number;
}

export interface IndicatorData {
  candles: Candle[];
  /** Open interest in coins per candle; present when the definition lists `'oi'` in `needs`. */
  oi?: (number | null)[];
}

export interface IndicatorResult {
  /** One array per plot key, each as long as `candles`; null where there is no value. */
  values: Record<string, (number | null)[]>;
  /** Optional colour per point: 'up' / 'down' (the theme's candle colours), a CSS colour, or null for the plot's own. */
  colors?: Record<string, (string | null)[]>;
}

/**
 * An indicator is a definition: plain data in, plain arrays out, no chart or DOM access. Built-in
 * indicators are written this way and the script engine (Milestone 7) will produce the same shape,
 * so the calculation can later move to a Web Worker without changing its callers.
 */
export interface IndicatorDef {
  id: string;
  name: string;
  short: string;
  /** On the price pane, or in a sub-pane of its own. */
  placement: 'overlay' | 'pane';
  inputs: InputSpec[];
  plots: PlotSpec[];
  /** Shading between two plots. */
  fills?: { from: string; to: string; color: string }[];
  /** Fixed horizontal levels, such as RSI 70 / 30. */
  guides?: { value: number; label?: string }[];
  /** Series needed beyond candles. */
  needs?: 'oi'[];
  /** How values are written on the axis and in the legend. */
  format: 'price' | 'volume' | 'oi' | 'percent' | 'number';
  /** Earlier points change when a bar is added, so the whole series is redrawn then. */
  repaints?: boolean;
  /** `params` have already been checked against `inputs` (see computeIndicator). */
  compute(data: IndicatorData, params: Params): IndicatorResult;
}
