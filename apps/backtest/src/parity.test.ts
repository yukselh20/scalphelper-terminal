import { SETUP_LONG_ID } from '@scalphelper/shared';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AlertStore } from '../../server/src/alertStore';
import { SetupScanner } from '../../server/src/setupScanner';
import { replay, type SignalRow } from './replay';
import { BULL_CANDLES, NO_DIV, shiftedBull, syntheticMarket, type CoinAt } from './testMarket';
import { DEFAULT_GRID, variantsFor } from './variants';

const MIN = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;
const D = Date.UTC(2023, 4, 10);
const at = (day: number, h: number, m = 0) => D + day * DAY + h * HOUR + m * MIN;
/** Live checks every 5 s. */
const LIVE_CHECK_MS = 5_000;

/**
 * Six coins and ten fillers over three days:
 * A top gainer throughout, with a newer divergence from day 1 12:00;
 * B red all day (price under the open); C's crowd flips to longs and back;
 * D drops out of the top 10 for ten hours and comes back; E has no divergence;
 * F turns red at midday on day 0 and green again on day 1.
 */
function coins(t: number): Record<string, CoinAt> {
  const out: Record<string, CoinAt> = {
    AUSDT_PERP: { chgPct: 60, candles: t >= at(1, 12) ? shiftedBull(4) : BULL_CANDLES },
    BUSDT_PERP: { chgPct: 55, price: 2, dayOpen: 3 },
    CUSDT_PERP: { chgPct: 50, long: t >= at(0, 18) && t < at(1, 6) ? 60 : 40 },
    DUSDT_PERP: { chgPct: t >= at(0, 10) && t < at(0, 20) ? 5 : 45 },
    EUSDT_PERP: { chgPct: 40, candles: NO_DIV },
    FUSDT_PERP: { chgPct: 35, price: t >= at(0, 12) && t < at(1, 0) ? 0.5 : 2 },
  };
  for (let k = 0; k < 10; k++) out[`F${k}USDT_PERP`] = { chgPct: 20, candles: NO_DIV };
  return out;
}

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

type Firing = { symbol: string; t: number; divKey: string | null };

async function live(fromMs: number, toMs: number): Promise<Firing[]> {
  const m = syntheticMarket(coins);
  let now = fromMs;
  const dir = mkdtempSync(join(tmpdir(), 'bt-parity-'));
  dirs.push(dir);
  let n = 0;
  const rules = new AlertStore({ dir, log: () => {}, newId: () => `r${++n}`, now: () => now });
  rules.load();
  const fired: Firing[] = [];
  const scanner = new SetupScanner({
    store: { snapshot: () => m.snapshotAt(now).rows },
    symbols: { all: () => m.snapshotAt(now).symbols },
    tickerAgeMs: () => 0,
    ratios: {
      series: async (id, _kind, period) => {
        const r = m.ratios(coins(now)[id]?.long ?? 40, now);
        return { data: period === '5m' ? r.p5m : r.p1h, cache: 'miss', upstreamMs: 0 };
      },
    },
    candles: {
      candles: async (id, tf) => ({ data: m.history.candlesAt(id.replace('_PERP', ''), tf as '4h', now)!, cache: 'hit', upstreamMs: 0 }),
      setExtraPins: () => {},
    },
    dayOpen: async (id) => ({ openTime: Math.floor(now / DAY) * DAY, open: m.snapshotAt(now).dayOpen(id)! }),
    rules,
    record: (_rule, items) => {
      for (const item of items) fired.push({ symbol: item.symbol, t: now, divKey: rules.cooldown(SETUP_LONG_ID, item.symbol)?.divKey ?? null });
      return [];
    },
    now: () => now,
  });
  // The market only changes on 15-minute boundaries, so live's 5-second checks reduce to the one at
  // the boundary and the one 5 s after it. Nothing is reset between checks: a listed coin is read
  // with the data held from its previous check, as live does.
  for (let t = fromMs; t <= toMs; t += 15 * MIN) {
    for (now = t; now <= t + LIVE_CHECK_MS; now += LIVE_CHECK_MS) {
      await scanner.check();
      // Requests started in this check land before the next one, 5 s later.
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  }
  return fired;
}

function backtest(fromMs: number, toMs: number): Firing[] {
  const m = syntheticMarket(coins);
  const signals: SignalRow[] = [];
  replay(m.timeline, m.history, variantsFor('long', DEFAULT_GRID).filter((v) => v.id === 'full'), { startMs: fromMs, signalsFromMs: fromMs, toMs }, (s) => signals.push(s));
  return signals.map((s) => ({ symbol: s.symbol, t: s.checkMs, divKey: s.divKey }));
}

describe('parity with the live SetupScanner', () => {
  it('fires the same coins with the same divergence, live at most one live check (5 s) late', async () => {
    const from = at(0, 0);
    const to = at(2, 23, 45);
    const expected = await live(from, to);
    const actual = backtest(from, to);
    expect(expected.length).toBeGreaterThanOrEqual(3);
    const summary = expected.map((f) => `${f.symbol.replace('USDT_PERP', '')} ${new Date(f.t).toISOString().slice(5, 16)}`);
    expect(summary).toEqual(['A 05-10T00:00', 'C 05-10T00:00', 'D 05-10T00:00', 'F 05-10T00:00', 'D 05-10T20:00', 'F 05-11T00:00', 'C 05-11T06:00', 'A 05-11T12:00']);
    expect(expected.at(-1)!.divKey).not.toBe(expected[0]!.divKey);
    expect(expected.map(({ symbol, divKey }) => ({ symbol, divKey }))).toEqual(actual.map(({ symbol, divKey }) => ({ symbol, divKey })));
    expected.forEach((f, i) => expect([0, LIVE_CHECK_MS]).toContain(f.t - actual[i]!.t));
  }, 60_000);
});
