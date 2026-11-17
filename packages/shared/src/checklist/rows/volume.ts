import { formatCompact } from '../../format';
import { missing } from '../missing';
import type { CheckDef } from '../types';
import type { MarketFilter } from '../../workspace';

const RANK_SET: Record<MarketFilter, (of: number) => string> = {
  crypto: (of) => `${of} crypto`,
  tradfi: (of) => `${of} TradFi`,
  all: (of) => `all ${of}`,
};

/** 24h USD volume, the coin's rank by it, and the last closed 4h bar against its average. Never leans. */
export const volume: CheckDef = {
  id: 'volume',
  name: 'Volume',
  role: 'condition',
  inputs: [{ key: 'avgBars', label: 'Average of (4h bars)', type: 'int', default: 20, min: 2, max: 200 }],
  label: () => 'Volume',
  needs: () => [{ kind: 'row' }, { kind: 'candles', tf: '4h' }],
  evaluate(data, params) {
    const absent = missing(data, { kind: 'row' });
    if (absent || !data.row) return absent ?? { lean: 'na', text: 'n/a · loading' };
    const parts = [`$${formatCompact(data.row.volUsd)} 24h`];
    // The count is the watchlist's market filter, named so it is not read as the whole of Binance.
    if (data.rank) parts.push(`#${data.rank.position} of ${RANK_SET[data.rank.market](data.rank.of)}`);
    const avgBars = params.avgBars as number;
    const closed = (data.candles['4h'] ?? []).slice(0, -1);
    if (closed.length >= avgBars + 1) {
      const last = closed[closed.length - 1]!;
      const before = closed.slice(-avgBars - 1, -1);
      const avg = before.reduce((sum, c) => sum + c.v, 0) / avgBars;
      if (avg > 0) parts.push(`4h bar ${(last.v / avg).toFixed(1)}× avg`);
    }
    return { lean: 'neutral', text: parts.join(' · ') };
  },
};
