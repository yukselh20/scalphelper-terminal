import { ALERT_DEFAULTS, setupStage1 } from '@scalphelper/shared';
import { describe, expect, it } from 'vitest';
import { candidateDays } from './candidates';
import { MarketTimeline } from './market';
import { byMonth, series15m } from './testKlines';
import { DEFAULT_GRID } from './variants';

const DAY = 86_400_000;
const D0 = Date.UTC(2023, 4, 1);

describe('candidateDays', () => {
  it('a top gainer on one day is a candidate that day and the 7 days before', () => {
    // A flat for 9 days, then +50 % on 2023-05-10; 15 flat coins with more volume.
    const n = 96 * 11;
    const pump = (i: number) => (i >= 96 * 9 ? { o: 1, c: i >= 96 * 9 + 4 ? 1.5 : 1, qv: 1 } : { o: 1, c: 1, qv: 1 });
    const data: Record<string, ReturnType<typeof series15m>> = { PUMPUSDT: series15m(D0, n, pump) };
    for (let k = 0; k < 15; k++) data[`F${k}USDT`] = series15m(D0, n, () => ({ o: 1, c: 1, qv: 1e6 }));
    const tl = new MarketTimeline(
      Object.keys(data).map((b) => ({ binance: b, id: `${b}_PERP`, kind: 'crypto' as const })),
      (b, m) => byMonth(data[b]!)(m),
    );
    const days = candidateDays(tl, D0 + 9 * DAY, D0 + 10 * DAY - 1, 'long', 1, { maxRank: 0, minVolUsd: 0 });
    const pumpDays = [...(days.get('PUMPUSDT_PERP') ?? [])].sort();
    expect(pumpDays).toEqual(['2023-05-03', '2023-05-04', '2023-05-05', '2023-05-06', '2023-05-07', '2023-05-08', '2023-05-09', '2023-05-10']);
  });

  it('short: the largest loser is the candidate, the largest gainer is not', () => {
    const move = (to: number) => series15m(D0, 96 * 2, (i) => ({ o: 1, c: i < 96 ? 1 : to, qv: 1 }));
    const data: Record<string, ReturnType<typeof series15m>> = { UPUSDT: move(1.5), DOWNUSDT: move(0.6), MILDUSDT: move(0.9) };
    const tl = new MarketTimeline(Object.keys(data).map((b) => ({ binance: b, id: `${b}_PERP`, kind: 'crypto' as const })), (b, m) => byMonth(data[b]!)(m));
    const T = D0 + DAY + 12 * 3_600_000;
    const pick = (side: 'long' | 'short') => [...candidateDays(tl, T, T, side, 1, { maxRank: 0, minVolUsd: 0 }).keys()];
    expect(pick('short')).toEqual(['DOWNUSDT_PERP']);
    expect(pick('long')).toEqual(['UPUSDT_PERP']);
  });

  it('a coin passing the volume level is a candidate whatever its gain', () => {
    const data = { BIGUSDT: series15m(D0, 96 * 3, () => ({ o: 1, c: 1, qv: 1e7 })), SMALLUSDT: series15m(D0, 96 * 3, () => ({ o: 1, c: 1.1, qv: 1 })) };
    const tl = new MarketTimeline(
      Object.keys(data).map((b) => ({ binance: b, id: `${b}_PERP`, kind: 'crypto' as const })),
      (b, m) => byMonth(data[b as keyof typeof data])(m),
    );
    const days = candidateDays(tl, D0 + 2 * DAY, D0 + 2 * DAY, 'long', 0, { maxRank: 0, minVolUsd: 50e6 });
    expect(days.has('BIGUSDT_PERP')).toBe(true);
    expect(days.has('SMALLUSDT_PERP')).toBe(false);
  });

  it('picked with the default volume level, the candidates hold every stage-1 pick of every grid level, loose included', () => {
    // 60 coins, 24h gains 0–59 % and 24h volumes $0–59M: some top gainers pass the loose level only.
    const data: Record<string, ReturnType<typeof series15m>> = {};
    for (let k = 0; k < 60; k++) data[`K${k}USDT`] = series15m(D0, 96 * 2, (i) => ({ o: 1, c: i < 96 ? 1 : 1 + ((k * 37) % 60) / 100, qv: (((k * 53) % 60) * 1e6) / 96 }));
    const tl = new MarketTimeline(Object.keys(data).map((b) => ({ binance: b, id: `${b}_PERP`, kind: 'crypto' as const })), (b, m) => byMonth(data[b]!)(m));
    const T = D0 + DAY + 12 * 3_600_000;
    const days = candidateDays(tl, T, T, 'long', Math.max(...DEFAULT_GRID.topN), DEFAULT_GRID.volume.find((v) => v.name === 'default')!);
    const snap = [...tl.snapshots(T, T)][0]!;
    for (const topN of DEFAULT_GRID.topN)
      for (const v of DEFAULT_GRID.volume)
        for (const pick of setupStage1(snap.rows, snap.symbols, 'crypto', { ...ALERT_DEFAULTS.setup, side: 'long', topN, maxRank: v.maxRank, minVolUsd: v.minVolUsd })) expect(days.get(pick.symbol)?.has('2023-05-02')).toBe(true);
  });
});
