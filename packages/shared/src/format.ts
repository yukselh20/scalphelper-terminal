const DASH = '–';

export function decimalsFromTickSize(tick: string): number {
  const dot = tick.indexOf('.');
  if (dot === -1) return 0;
  return tick.slice(dot + 1).replace(/0+$/, '').length;
}

/** One formatter per decimals count: building an Intl formatter on every call is slow. */
const PRICE_FORMATS = new Map<number, Intl.NumberFormat>();

export function formatPrice(value: number | null | undefined, decimals: number): string {
  if (value == null || !Number.isFinite(value)) return DASH;
  let format = PRICE_FORMATS.get(decimals);
  if (!format) PRICE_FORMATS.set(decimals, (format = new Intl.NumberFormat('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals })));
  return format.format(value);
}

const UNITS: [number, string][] = [
  [1e12, 'T'],
  [1e9, 'B'],
  [1e6, 'M'],
  [1e3, 'K'],
];

/** `value` (below 1,000 in size) written with `digits` significant digits. */
function significant(value: number, digits: number): string {
  const abs = Math.abs(value);
  const whole = abs >= 100 ? 3 : abs >= 10 ? 2 : 1;
  return value.toFixed(Math.max(0, digits - whole));
}

/** 8.17B, 524M, 5.50K: `digits` significant digits (3 unless said otherwise) and a unit. */
export function formatCompact(value: number | null | undefined, digits = 3): string {
  if (value == null || !Number.isFinite(value)) return DASH;
  if (Number.isInteger(value) && Math.abs(value) < 1000) return String(value);
  // Rounded first, so 999,600 picks its unit as 1,000,000 and reads 1.00M, not 1000K.
  const rounded = Number(value.toPrecision(digits));
  const abs = Math.abs(rounded);
  for (const [size, suffix] of UNITS) {
    if (abs >= size) return significant(rounded / size, digits) + suffix;
  }
  return significant(rounded, digits);
}

export function formatPct(value: number | null | undefined, digits = 2): string {
  if (value == null || !Number.isFinite(value)) return DASH;
  const text = value.toFixed(digits);
  return `${value > 0 ? '+' : ''}${text}%`;
}

const pad = (n: number) => String(n).padStart(2, '0');

export function formatCountdown(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const days = Math.floor(total / 86400);
  const hours = Math.floor((total % 86400) / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  if (days > 0) return `${days}d ${pad(hours)}:${pad(minutes)}`;
  if (hours > 0) return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}`;
  return `${pad(minutes)}:${pad(seconds)}`;
}
