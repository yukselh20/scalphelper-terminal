import { describe, expect, it } from 'vitest';
import type { Readings } from './filters';
import type { Outcome } from './outcomes';
import type { SignalRow } from './replay';
import { renderReport, signalsCsvLines, type ReportInput } from './report';

const DAY = 86_400_000;
const IS_END = Date.UTC(2025, 6, 1) - 1;
const VARIANTS = ['full', 'baseline', 'drop1', 'drop2', 'drop3', 'drop4', 'drop5', 'grid:n10-vdefault-p1-4h-h1', 'grid:n5-vstrict-p0-1h-h0'];

function signal(variant: string, i: number, t: number): ReportInput['signals'][number] {
  const row: SignalRow = { variant, side: 'long', symbol: `C${i % 7}USDT_PERP`, checkMs: t, conditions: [{ label: 'Top gainer', held: true, text: '#1, of 3' }], divKey: 'bull:1:2' };
  // The first grid variant earns more; everything else a little.
  const edge = variant === 'grid:n10-vdefault-p1-4h-h1' ? 1 : 0.1;
  const outcomes: Outcome[] = (['1h', '4h', '24h'] as const).map((horizon, k) => {
    const net = edge + ((i * 7 + k) % 5) - 2;
    return { horizon, entryMs: t, entry: 1, exitMs: t + 1, exit: 1, heldMin: 60, grossPct: net + 0.14, fundingPct: 0, netPct: net, mfePct: 2, maePct: -1, delisted: false, incomplete: false };
  });
  const readings: Readings = { btc: i % 3 === 0 ? 'up' : 'down', oiChgPct: (i % 20) - 10, takerMean: 1, dayOpenDistPct: i % 40 };
  return { row, outcomes, readings };
}

function input(): ReportInput {
  const signals: ReportInput['signals'] = [];
  for (const v of VARIANTS) {
    for (let i = 0; i < 80; i++) signals.push(signal(v, i, Date.UTC(2023, 0, 1) + i * 5 * DAY));
    for (let i = 0; i < 40; i++) signals.push(signal(v, i, Date.UTC(2025, 7, 1) + i * 2 * DAY));
  }
  return {
    side: 'long',
    signals,
    coverage: { symbols: 700, delisted: 120, fromMs: Date.UTC(2022, 0, 1), toMs: Date.UTC(2026, 10, 1), missing: { metrics: 3 }, checks: 1000, naCrowd: 4, naDiv: 2, noEntry: 1, incomplete: { '24h': 2 } },
    costs: { feePct: 0.05, slipPct: 0.02 },
    isEndMs: IS_END,
    commit: 'abc1234',
  };
}

describe('renderReport', () => {
  const md = renderReport(input());

  it('has the seven sections in order', () => {
    const headings = ['## Data and assumptions', '## Full setup vs baseline', '## Ablation', '## Threshold grid', '## Horizons and stops', '## Filters', '## Robustness'];
    const at = headings.map((h) => md.indexOf(h));
    expect(at.every((i) => i >= 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
  });

  it('states the costs and the approximations', () => {
    expect(md).toContain('0.05 %');
    expect(md).toContain('15-minute');
    expect(md).toContain('abc1234');
  });

  it('chooses the stronger grid variant and prints out-of-sample rows only for it and the full setup', () => {
    expect(md).toContain('Chosen: `grid:n10-vdefault-p1-4h-h1`');
    const unchosen = 'grid:n5-vstrict-p0-1h-h0';
    const lines = md.split('\n').filter((l) => l.includes(unchosen));
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.every((l) => !l.includes('| OOS |'))).toBe(true);
  });

  it('stops with an error when the baseline has no in-sample signals', () => {
    const noBaseline = input();
    noBaseline.signals = noBaseline.signals.filter((s) => !(s.row.variant === 'baseline' && s.row.checkMs <= IS_END));
    expect(() => renderReport(noBaseline)).toThrow(/baseline has no in-sample/);
    expect(() => [...signalsCsvLines(noBaseline)]).toThrow(/baseline has no in-sample/);
  });

  it('marks rows with fewer than 30 signals', () => {
    // OOS by quarter splits 40 signals into quarters of fewer than 30.
    expect(md).toContain('too few to judge');
  });

  it('a too-few row prints no percentiles: no MFE or MAE medians either', () => {
    const rows = md.split('\n').filter((l) => l.includes('| OOS |') && l.includes('too few to judge'));
    expect(rows.length).toBeGreaterThan(0);
    // Only the delisted share keeps a value ("0 %"); no signed percentages.
    for (const r of rows) expect(r).not.toMatch(/[+−]\d/);
  });

  it('the stop table says "too few to judge" for fewer than 30 winners, with no percentiles', () => {
    // Out-of-sample, 40 signals per variant, 24 of them winners.
    const stops = md.split('## Horizons and stops')[1]!.split('## Filters')[0]!.split('\n').filter((l) => /^\| `full` \| (1h|4h|24h) \| \d+ \|/.test(l));
    expect(stops).toHaveLength(3);
    for (const r of stops) {
      expect(r).toContain('| 24 | too few to judge |');
      expect(r).not.toMatch(/[+−]\d/);
    }
  });
});

describe('signalsCsvLines', () => {
  it('a header and one line per signal and horizon, quoting fields with commas', () => {
    const one = { ...input(), signals: [signal('full', 1, Date.UTC(2023, 0, 1)), { ...signal('full', 2, Date.UTC(2023, 0, 2)), outcomes: null }, signal('baseline', 3, Date.UTC(2023, 0, 3))] };
    const lines = [...signalsCsvLines(one)];
    expect(lines[0]).toMatch(/^variant,side,symbol,check_time/);
    expect(lines).toHaveLength(1 + 3 + 1 + 3);
    expect(lines[1]).toContain('"#1, of 3"');
    expect(lines[4]).toContain('no entry');
  });

  it('in-sample lines for every variant; out-of-sample lines only for the chosen grid variant and the baseline', () => {
    const rows = [...signalsCsvLines(input())].slice(1).map((l) => l.split(','));
    const variants = (per: string) => new Set(rows.filter((c) => c[4] === per).map((c) => c[0]));
    expect(variants('IS')).toEqual(new Set(VARIANTS));
    expect(variants('OOS')).toEqual(new Set(['baseline', 'grid:n10-vdefault-p1-4h-h1']));
  });
});
