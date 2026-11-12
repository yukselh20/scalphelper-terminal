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
