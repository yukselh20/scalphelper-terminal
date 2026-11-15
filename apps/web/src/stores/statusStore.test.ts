import type { Health } from '@scalphelper/shared';
import { beforeEach, describe, expect, it } from 'vitest';
import { useStatusStore } from './statusStore';

const store = () => useStatusStore.getState();
beforeEach(() => store().reset());

describe('statusStore epoch (when the chart must reload)', () => {
  it('does not ask for a reload during a normal first connection', () => {
    store().setBackendUp(true);
    store().setBinance('up');
    expect(store().epoch).toBe(0);
  });

  it('asks for a reload when the backend comes back after being lost', () => {
    store().setBackendUp(true);
    store().setBinance('up');
    store().setBackendUp(false);
    store().setBackendUp(true);
    expect(store().epoch).toBe(1);
  });

  it('asks for a reload when the backend becomes reachable after a failed first attempt', () => {
    store().setBackendUp(false);
    store().setBackendUp(true);
    expect(store().epoch).toBe(1);
  });

  it('asks for a reload when Binance comes back after a drop', () => {
    store().setBackendUp(true);
    store().setBinance('up');
    store().setBinance('reconnecting');
    expect(store().epoch).toBe(0);
    store().setBinance('up');
    expect(store().epoch).toBe(1);
  });

  it('does not count repeated identical status messages', () => {
    store().setBackendUp(true);
    store().setBinance('up');
    store().setBinance('up');
    store().setBackendUp(true);
    expect(store().epoch).toBe(0);
  });

  it('does not count the status message that follows a backend reconnect a second time', () => {
    store().setBackendUp(true);
    store().setBinance('up');
    store().setBackendUp(false);
    store().setBackendUp(true);
    store().setBinance('up');
    expect(store().epoch).toBe(1);
  });
});

describe('statusStore health', () => {
  const health = (used: number): Health => ({
    ok: true,
    binance: { rest: true, ws: true },
    proxy: false,
    symbols: 756,
    oiWindowMin: 15,
    weight: { used, limit: 2400 },
    oiHist: { used: 0, limit: 1000 },
    sweep: { targetSec: 30, actualSec: 30 },
  });

  it('has no health and is not throttled before the first answer', () => {
    expect(store().health).toBeNull();
    expect(store().throttled).toBe(false);
  });

  it('keeps the latest health answer', () => {
    store().setHealth(health(984));
    expect(store().health?.weight).toEqual({ used: 984, limit: 2400 });
  });

  it('is throttled from 90 % of the request weight, and not below', () => {
    store().setHealth(health(2159));
    expect(store().throttled).toBe(false);
    store().setHealth(health(2160));
    expect(store().throttled).toBe(true);
    store().setHealth(health(100));
    expect(store().throttled).toBe(false);
  });

  it('is not throttled by an answer from an older backend without weight', () => {
    store().setHealth({ ...health(0), weight: undefined } as unknown as Health);
    expect(store().throttled).toBe(false);
  });

  it('forgets the health on reset', () => {
    store().setHealth(health(2300));
    store().reset();
    expect(store().health).toBeNull();
    expect(store().throttled).toBe(false);
  });
});
