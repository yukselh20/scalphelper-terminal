import { describe, expect, it } from 'vitest';
import { loadConfig } from './config';

describe('loadConfig', () => {
  it('has local single-user defaults', () => {
    const c = loadConfig({});
    expect(c).toMatchObject({
      port: 8787,
      host: '127.0.0.1',
      httpsProxy: undefined,
      restBase: 'https://fapi.binance.com',
      wsBase: 'wss://fstream.binance.com/market',
      sweepIntervalMs: 30_000,
      selectedPollMs: 5_000,
      oiWindowMs: 15 * 60_000,
      oiRetentionMs: 60 * 60_000,
      sweepConcurrency: 10,
      backfillConcurrency: 3,
    });
  });

  it('reads overrides from the environment', () => {
    const c = loadConfig({ PORT: '9000', HTTPS_PROXY: 'http://127.0.0.1:1080', OI_WINDOW_MIN: '5', BINANCE_WS: 'wss://example.test/x' });
    expect(c.port).toBe(9000);
    expect(c.httpsProxy).toBe('http://127.0.0.1:1080');
    expect(c.oiWindowMs).toBe(5 * 60_000);
    expect(c.wsBase).toBe('wss://example.test/x');
  });

  it('accepts lowercase https_proxy and treats empty as unset', () => {
    expect(loadConfig({ https_proxy: 'http://p:1' }).httpsProxy).toBe('http://p:1');
    expect(loadConfig({ HTTPS_PROXY: '' }).httpsProxy).toBeUndefined();
  });

  it('ignores non-numeric numbers', () => {
    expect(loadConfig({ PORT: 'abc', OI_WINDOW_MIN: '-3' })).toMatchObject({ port: 8787, oiWindowMs: 15 * 60_000 });
  });
});
