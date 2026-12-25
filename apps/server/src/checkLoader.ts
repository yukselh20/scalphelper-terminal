import { needKey, ratioKey, type Candle, type CheckData, type FundingSample, type Need, type OiPoint, type RatioKind, type RatioPeriod, type RatioPoint, type TimeframeId } from '@scalphelper/shared';
import type { Lane, RunOptions } from './budget';
import { OiLimitError, type Timed } from './candleCache';

/** Closed bars plus the forming one: enough for every checklist row. */
const CANDLE_BARS = 499;

export interface CheckSources {
  funding: { samples(id: string): FundingSample[] };
  ratios: { series(id: string, kind: RatioKind, period: RatioPeriod, lane: Lane, options?: RunOptions): Promise<Timed<RatioPoint[]>> };
  candles: { candles(id: string, tf: TimeframeId, limit: number, lane: Lane): Promise<Timed<Candle[]>> };
  /** Without it, open interest is not read. */
  oi?: { oiHistory(id: string, tf: TimeframeId, lane: Lane, options: { raw?: boolean }): Promise<Timed<OiPoint[]>> };
}

/** A coin's checklist data with nothing fetched yet. */
export const emptyCheckData = (base: Pick<CheckData, 'row' | 'symbol'> & Partial<Pick<CheckData, 'rank' | 'depth'>>): CheckData => ({
  candles: {},
  oi: {},
  row: base.row,
  symbol: base.symbol,
  rank: base.rank ?? null,
  reasons: {},
  ratios: {},
  fundingHist: null,
  depth: base.depth ?? null,
});

/**
 * Reads what the checklist rows need for one coin into `data`, all in the `alerts` lane. Each part
 * arrives on its own; one that fails leaves its reason. Never rejects.
 */
export async function loadCheckData(sources: CheckSources, id: string, needs: Need[], data: CheckData, wanted: RunOptions): Promise<void> {
  const why = (err: unknown) => (err instanceof OiLimitError ? 'waiting for Binance limit' : 'no data');
  await Promise.all(
    needs.map(async (need) => {
      try {
        if (need.kind === 'candles') data.candles[need.tf] = (await sources.candles.candles(id, need.tf, CANDLE_BARS, 'alerts')).data;
        else if (need.kind === 'ratio') data.ratios[ratioKey(need.ratio, need.period)] = (await sources.ratios.series(id, need.ratio, need.period, 'alerts', wanted)).data;
        else if (need.kind === 'fundingHist') data.fundingHist = sources.funding.samples(id);
        else if (need.kind === 'oi' && sources.oi) data.oi[need.tf] = (await sources.oi.oiHistory(id, need.tf, 'alerts', { raw: true })).data;
      } catch (err) {
        data.reasons[needKey(need)] = why(err);
      }
    }),
  );
}
