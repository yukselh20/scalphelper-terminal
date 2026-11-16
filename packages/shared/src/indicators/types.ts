import type { TimeframeId } from '../timeframes';
import type { Candle } from '../types';
import type { Source } from './math';

export type Params = Record<string, number | string | boolean>;

/** Shared by every input: a heading in the settings dialog, and whether the legend label prints it. */
interface InputCommon {
  key: string;
  label: string;
  /** Inputs with the same group are shown under one heading in the settings dialog. */
  group?: string;
  /** `false` leaves the input out of `paramsLabel` ('RSI 14', not 'RSI 14 2 5 5 60'). */
  inLabel?: false;
}

export type InputSpec =
  | (InputCommon & { type: 'int' | 'float'; default: number; min?: number; max?: number; step?: number })
  | (InputCommon & { type: 'source'; default: Source })
  | (InputCommon & { type: 'bool'; default: boolean })
  | (InputCommon & { type: 'tf'; default: TimeframeId; options: TimeframeId[] });

/**
 * A line between two points drawn by an indicator, such as a divergence. Indexes are candle indexes
 * of the data the indicator was computed on.
 */
export interface Mark {
  /** Stable across recomputes, so an unchanged mark is not redrawn. */
  id: string;
  /** `'price'` for the candle series, or a plot key of this indicator. */
  on: 'price' | string;
  from: { i: number; value: number };
  to: { i: number; value: number };
  /** The theme's candle colours. */
  tone: 'up' | 'down';
  dashed?: boolean;
  /**
   * `kind` ('Bull', 'H Bear', …) and, on price marks, `source` (a compact indicator name) let the
   * chart merge labels that land on the same bar and side, e.g. into "RSI+Stoch Bear".
   */
  label?: { i: number; text: string; source?: string; kind?: string };
}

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
  /** Lines drawn between points, on the price pane or on this indicator's plots. */
  marks?: Mark[];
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
