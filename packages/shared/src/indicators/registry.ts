import { accdist } from './accdist';
import { bb } from './bb';
import { ema } from './ema';
import { linreg } from './linreg';
import { SOURCES, type Source } from './math';
import { oi } from './oi';
import { rsi } from './rsi';
import { stochrsi } from './stochrsi';
import type { IndicatorData, IndicatorDef, IndicatorResult, InputSpec, Params } from './types';
import { volume } from './volume';

const DEFS: IndicatorDef[] = [volume, oi, ema, bb, rsi, stochrsi, linreg, accdist];
const byId = new Map(DEFS.map((def) => [def.id, def]));

export function getIndicator(defId: string): IndicatorDef | undefined {
  return byId.get(defId);
}

export function listIndicators(): IndicatorDef[] {
  return [...DEFS];
}

/** Anything with inputs: indicator definitions and checklist row definitions. */
type HasInputs = { inputs: InputSpec[] };

export function defaultParams(def: HasInputs): Params {
  return Object.fromEntries(def.inputs.map((input) => [input.key, input.default]));
}

/** Params that are safe to compute with: wrong types fall back to the default, numbers are clamped. */
export function cleanParams(def: HasInputs, params: Params): Params {
  const out: Params = {};
  for (const input of def.inputs) {
    const value = params[input.key];
    if (input.type === 'bool') {
      out[input.key] = typeof value === 'boolean' ? value : input.default;
    } else if (input.type === 'source') {
      out[input.key] = SOURCES.includes(value as Source) ? (value as Source) : input.default;
    } else if (input.type === 'tf') {
      out[input.key] = (input.options as string[]).includes(value as string) ? (value as string) : input.default;
    } else if (typeof value !== 'number' || !Number.isFinite(value)) {
      out[input.key] = input.default;
    } else {
      const rounded = input.type === 'int' ? Math.round(value) : value;
      out[input.key] = Math.min(input.max ?? Infinity, Math.max(input.min ?? -Infinity, rounded));
    }
  }
  return out;
}

/** Runs a definition. This is the only way callers compute an indicator, so every definition sees clean params. */
export function computeIndicator(def: IndicatorDef, data: IndicatorData, params: Params): IndicatorResult {
  return def.compute(data, cleanParams(def, params));
}

/** 'BB 20 2', 'EMA 200 hl2': the short name, the numbers, and the source when it is not the close. */
export function paramsLabel(def: IndicatorDef, params: Params): string {
  const clean = cleanParams(def, params);
  const parts = [def.short];
  for (const input of def.inputs) {
    const value = clean[input.key];
    if (input.inLabel === false) continue;
    if (input.type === 'int' || input.type === 'float') parts.push(String(value));
    else if (input.type === 'source' && value !== 'close') parts.push(String(value));
  }
  return parts.join(' ');
}
