import { strToU8, zipSync } from 'fflate';
import { createHash } from 'node:crypto';
import { DATA_HOST, type Fetcher } from './listing';

// Test helper: a fake data.binance.vision bucket (and exchangeInfo) with 13 synthetic symbols over
// January and February 2023; CUSDT trades in January only.

const MIN = 60_000;
const DAY = 86_400_000;
const MONTHS = ['2023-01', '2023-02'];
const LIVE = Array.from({ length: 11 }, (_, k) => `S${k}USDT`);
/** CUSDT trades in January only (delisted); BTCUSDT is the reference. */
const SYMBOLS = [...LIVE, 'CUSDT', 'BTCUSDT'];
const monthsOf = (s: string) => (s === 'CUSDT' ? ['2023-01'] : MONTHS);
const monthStart = (m: string) => Date.UTC(+m.slice(0, 4), +m.slice(5) - 1, 1);
const monthEnd = (m: string) => (m === '2023-01' ? Date.UTC(2023, 1, 1) : Date.UTC(2023, 2, 1));
const days = (m: string) => Array.from({ length: (monthEnd(m) - monthStart(m)) / DAY }, (_, i) => new Date(monthStart(m) + i * DAY).toISOString().slice(0, 10));

/** Each coin swings on its own phase, so the top-10 by 24h % keeps changing. */
const price = (s: string, t: number) => 100 * (1 + 0.1 * Math.sin((2 * Math.PI * t) / (3 * DAY) + SYMBOLS.indexOf(s)));
function klines(s: string, stepMs: number, m: string): string {
  const rows: string[] = [];
  for (let t = monthStart(m); t < monthEnd(m); t += stepMs) {
    const o = price(s, t);
    const c = price(s, t + stepMs);
    rows.push(`${t},${o},${Math.max(o, c) * 1.001},${Math.min(o, c) * 0.999},${c},10,${t + stepMs - 1},${1e6 * (1 + SYMBOLS.indexOf(s))},5,1,1,0`);
  }
  return rows.join('\n');
}
function metrics(s: string, day: string): string {
  const start = Date.parse(`${day}T00:00:00Z`);
  const rows = ['create_time,symbol,sum_open_interest,sum_open_interest_value,count_toptrader_long_short_ratio,sum_toptrader_long_short_ratio,count_long_short_ratio,sum_taker_long_short_vol_ratio'];
  for (let k = 0; k < 288; k++) {
    const t = start + k * 5 * MIN;
    rows.push(`${new Date(t).toISOString().slice(0, 19).replace('T', ' ')},${s},${1000 + k},${1e5},1,1,${1 + 0.3 * Math.sin(t / (2 * DAY) + SYMBOLS.indexOf(s))},1`);
  }
  return rows.join('\n');
}
function funding(m: string): string {
  const rows = ['calc_time,funding_interval_hours,last_funding_rate'];
  for (let t = monthStart(m); t < monthEnd(m); t += 8 * 3_600_000) rows.push(`${t},8,0.0001`);
  return rows.join('\n');
}

/** The fake bucket: every key it holds, built on demand. */
function bucketFiles(): Map<string, () => string> {
  const files = new Map<string, () => string>();
  for (const s of SYMBOLS)
    for (const m of monthsOf(s)) {
      const k = (tf: string) => `data/futures/um/monthly/klines/${s}/${tf}/${s}-${tf}-${m}.zip`;
      files.set(k('15m'), () => klines(s, 15 * MIN, m));
      files.set(k('1h'), () => klines(s, 60 * MIN, m));
      files.set(k('4h'), () => klines(s, 240 * MIN, m));
      files.set(k('1m'), () => klines(s, MIN, m));
      files.set(`data/futures/um/monthly/fundingRate/${s}/${s}-fundingRate-${m}.zip`, () => funding(m));
      for (const d of days(m)) files.set(`data/futures/um/daily/metrics/${s}/${s}-metrics-${d}.zip`, () => metrics(s, d));
    }
  return files;
}

export function fakeBinance() {
  const files = bucketFiles();
  const zips = new Map<string, Uint8Array>();
  const zipOf = (key: string) => {
    let z = zips.get(key);
    if (!z) zips.set(key, (z = zipSync({ [key.split('/').pop()!.replace('.zip', '.csv')]: strToU8(files.get(key)!()) })));
    return z;
  };
  const calls = { data: 0, listing: 0, exchangeInfo: 0 };
  const xml = (inner: string) => strToU8(`<ListBucketResult><IsTruncated>false</IsTruncated>${inner}</ListBucketResult>`);
  const fetch: Fetcher = async (url) => {
    if (url.includes('exchangeInfo')) {
      calls.exchangeInfo++;
      return { status: 200, body: strToU8(JSON.stringify({ symbols: LIVE.map((symbol) => ({ symbol, contractType: 'PERPETUAL' })) })) };
    }
    if (url.includes('?')) {
      calls.listing++;
      const prefix = new URL(url).searchParams.get('prefix')!;
      if (prefix === 'data/futures/um/monthly/klines/') return { status: 200, body: xml(SYMBOLS.map((s) => `<CommonPrefixes><Prefix>${prefix}${s}/</Prefix></CommonPrefixes>`).join('')) };
      const keys = [...files.keys()].filter((k) => k.startsWith(prefix));
      return { status: 200, body: xml(keys.flatMap((k) => [`<Contents><Key>${k}</Key></Contents>`, `<Contents><Key>${k}.CHECKSUM</Key></Contents>`]).join('')) };
    }
    calls.data++;
    const key = url.replace(`${DATA_HOST}/`, '');
    if (key.endsWith('.CHECKSUM')) {
      const zipKey = key.slice(0, -9);
      if (!files.has(zipKey)) return { status: 404, body: new Uint8Array() };
      return { status: 200, body: strToU8(`${createHash('sha256').update(zipOf(zipKey)).digest('hex')}  x.zip`) };
    }
    return files.has(key) ? { status: 200, body: zipOf(key) } : { status: 404, body: new Uint8Array() };
  };
  return { fetch, calls };
}

