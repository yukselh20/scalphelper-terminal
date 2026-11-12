import { describe, expect, it } from 'vitest';
import { connectionLabel, utcOffsetLabel } from './StatusBar';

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
