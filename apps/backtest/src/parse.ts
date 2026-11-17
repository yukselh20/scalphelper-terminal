// CSV parsing for data.binance.vision files. Columns come back as typed arrays; a field that is
// empty or not a number is NaN, never zero.

/** Bars sorted by `openMs` (unix ms), duplicates dropped. `qv` = quote (USDT) volume. */
export interface KlineCols {
  openMs: Float64Array;
  o: Float64Array;
  h: Float64Array;
  l: Float64Array;
  c: Float64Array;
  v: Float64Array;
  qv: Float64Array;
}

export interface MetricsCols {
  tMs: Float64Array;
  /** `sum_open_interest` (contracts). */
  oi: Float64Array;
  oiValue: Float64Array;
  /** `count_long_short_ratio`: all accounts, long / short. */
  accRatio: Float64Array;
  /** `sum_taker_long_short_vol_ratio`. */
  taker: Float64Array;
}

/** `rate` as a fraction per settlement (0.0001 = 0.01 %). */
export interface FundingRow {
  tMs: number;
  rate: number;
}

/** Some files (spot since 2025, maybe others) carry microseconds; anything above 1e14 is taken as µs. */
export const toMs = (raw: number): number => (raw > 1e14 ? Math.floor(raw / 1000) : raw);

/** Share of accounts long from the long/short ratio, rounded to 4 decimals as the live API's `longAccount`. */
export const longShare = (r: number): number => Math.round((r / (1 + r)) * 10_000) / 10_000;

const num = (s: string | undefined): number => (s === undefined || s.trim() === '' ? NaN : Number(s));

function lines(csv: string): string[][] {
  const out: string[][] = [];
  for (const line of csv.split(/\r?\n/)) {
    if (line.trim() === '') continue;
    const cells = line.split(',');
    // A header row starts with a name, not a number or a date.
    if (/^[a-z_]+$/i.test(cells[0]!.trim())) continue;
    out.push(cells);
  }
  return out;
}

export function parseKlines(csv: string): KlineCols {
  const byOpen = new Map<number, string[]>();
  for (const cells of lines(csv)) {
    const openMs = toMs(num(cells[0]));
    if (Number.isFinite(openMs)) byOpen.set(openMs, cells);
  }
  const keys = [...byOpen.keys()].sort((a, b) => a - b);
  const n = keys.length;
  const cols: KlineCols = { openMs: new Float64Array(n), o: new Float64Array(n), h: new Float64Array(n), l: new Float64Array(n), c: new Float64Array(n), v: new Float64Array(n), qv: new Float64Array(n) };
  keys.forEach((t, i) => {
    const cells = byOpen.get(t)!;
    cols.openMs[i] = t;
    cols.o[i] = num(cells[1]);
    cols.h[i] = num(cells[2]);
    cols.l[i] = num(cells[3]);
    cols.c[i] = num(cells[4]);
    cols.v[i] = num(cells[5]);
    cols.qv[i] = num(cells[7]);
  });
  return cols;
}

/** `YYYY-MM-DD HH:MM:SS` in UTC. */
function utcMs(text: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/.exec(text.trim());
  return m ? Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!, +m[6]!) : NaN;
}

export function parseMetrics(csv: string): MetricsCols {
  const rows = lines(csv)
    .map((cells) => ({ t: utcMs(cells[0]!), cells }))
    .filter((r) => Number.isFinite(r.t))
    .sort((a, b) => a.t - b.t);
  const n = rows.length;
  const cols: MetricsCols = { tMs: new Float64Array(n), oi: new Float64Array(n), oiValue: new Float64Array(n), accRatio: new Float64Array(n), taker: new Float64Array(n) };
  rows.forEach(({ t, cells }, i) => {
    cols.tMs[i] = t;
    cols.oi[i] = num(cells[2]);
    cols.oiValue[i] = num(cells[3]);
    cols.accRatio[i] = num(cells[6]);
    cols.taker[i] = num(cells[7]);
  });
  return cols;
}

export function parseFunding(csv: string): FundingRow[] {
  const out: FundingRow[] = [];
  for (const cells of lines(csv)) {
    const tMs = toMs(num(cells[0]));
    const rate = num(cells[2]);
    if (Number.isFinite(tMs) && Number.isFinite(rate)) out.push({ tMs, rate });
  }
  return out.sort((a, b) => a.tMs - b.tMs);
}
