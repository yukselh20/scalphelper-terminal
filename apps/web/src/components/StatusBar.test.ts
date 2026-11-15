import type { Health } from '@scalphelper/shared';
import { describe, expect, it } from 'vitest';
import { budgetLabel, connectionLabel, perfLabel, utcOffsetLabel } from './StatusBar';

describe('utcOffsetLabel', () => {
  it('formats offsets east and west of UTC', () => {
    expect(utcOffsetLabel(-180)).toBe('UTC+3');
    expect(utcOffsetLabel(0)).toBe('UTC+0');
    expect(utcOffsetLabel(300)).toBe('UTC-5');
    expect(utcOffsetLabel(-330)).toBe('UTC+5:30');
  });
});

describe('connectionLabel', () => {
  it('is live only when both the backend and Binance are up', () => {
    expect(connectionLabel(true, 'up')).toEqual({ level: 'ok', text: 'Live' });
  });
  it('warns while Binance is reconnecting', () => {
    expect(connectionLabel(true, 'reconnecting').level).toBe('warn');
  });
  it('reports the backend being offline, whatever Binance last said', () => {
    expect(connectionLabel(false, 'up').level).toBe('bad');
    expect(connectionLabel(false, 'up').text).toContain('Backend offline');
  });
  it('says connecting before the first attempt finishes', () => {
    expect(connectionLabel(null, 'reconnecting')).toEqual({ level: 'warn', text: 'Connecting to backend…' });
  });
});

const health = (patch: Partial<Health> = {}): Health => ({
  ok: true,
  binance: { rest: true, ws: true },
  proxy: false,
  symbols: 758,
  oiWindowMin: 15,
  weight: { used: 984, limit: 2400 },
  oiHist: { used: 12, limit: 1000 },
  sweep: { targetSec: 30, actualSec: 30 },
  ...patch,
});

describe('status bar labels', () => {
  it('shows used weight as a percentage', () => {
    expect(budgetLabel(health())).toEqual({ level: 'ok', text: 'weight 41%' });
    expect(budgetLabel(null)).toBeNull();
  });

  it('turns amber and says so when the sweep takes more than half again as long as it should', () => {
    expect(budgetLabel(health({ sweep: { targetSec: 30, actualSec: 45 } }))!.level).toBe('ok');
    expect(budgetLabel(health({ sweep: { targetSec: 30, actualSec: 52.4 } }))).toEqual({ level: 'warn', text: 'weight 41% · OI sweep slowed to 52 s' });
  });

  it('writes switch timings as last / median / p95', () => {
    expect(perfLabel({ cached: { n: 50, last: 38, median: 44, p95: 71, oiMedian: 12 }, tab: null, uncached: { n: 3, last: 512.4, median: 498, p95: 640, oiMedian: null } })).toBe(
      'cached 38 / 44 / 71 ms (n=50) · uncached 512 / 498 / 640 ms (n=3)',
    );
    expect(perfLabel({ cached: null, tab: null, uncached: null })).toBe('no switches measured yet');
  });
});
