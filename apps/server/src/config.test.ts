import { describe, expect, it } from 'vitest';
import { loadConfig, redactUrl } from './config';

describe('loadConfig', () => {
  it('keeps the workspace in DATA_DIR, by default .data in the repository', () => {
    expect(loadConfig({ DATA_DIR: 'D:/scalp-data' }).dataDir).toBe('D:/scalp-data');
    const fallback = loadConfig({}).dataDir.replace(/\\/g, '/');
    expect(fallback.endsWith('/.data')).toBe(true);
    expect(fallback.endsWith('/apps/.data')).toBe(false);
  });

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
      allowedOrigins: ['http://127.0.0.1:5173', 'http://localhost:5173'],
    });
  });

  it('has the Market Overview defaults and their overrides', () => {
    expect(loadConfig({})).toMatchObject({ publicWsBase: 'wss://fstream.binance.com/public', depthBandPct: 1 });
    expect(loadConfig({ BINANCE_WS_PUBLIC: 'wss://example.test/p', DEPTH_BAND_PCT: '0.5' })).toMatchObject({ publicWsBase: 'wss://example.test/p', depthBandPct: 0.5 });
    expect(loadConfig({ DEPTH_BAND_PCT: 'x' }).depthBandPct).toBe(1);
    expect(loadConfig({}).spotRestBase).toBe('https://api.binance.com');
    expect(loadConfig({})).toMatchObject({ coingeckoApiKey: undefined, coingeckoMonthlyCap: 8000 });
    expect(loadConfig({ COINGECKO_API_KEY: 'k', COINGECKO_MONTHLY_CAP: '500' })).toMatchObject({ coingeckoApiKey: 'k', coingeckoMonthlyCap: 500 });
    expect(loadConfig({ COINGECKO_API_KEY: '' }).coingeckoApiKey).toBeUndefined();
    expect(loadConfig({ BINANCE_SPOT_REST: 'https://spot.example.test' }).spotRestBase).toBe('https://spot.example.test');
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
  it('reads a comma-separated list of allowed browser origins', () => {
    expect(loadConfig({ ALLOWED_ORIGINS: ' http://127.0.0.1:3000 , https://terminal.example.com/ ,, ' }).allowedOrigins).toEqual([
      'http://127.0.0.1:3000',
      'https://terminal.example.com',
    ]);
    expect(loadConfig({ ALLOWED_ORIGINS: '' }).allowedOrigins).toEqual(['http://127.0.0.1:5173', 'http://localhost:5173']);
  });

  it('keeps enough OI history for a long change window', () => {
    expect(loadConfig({ OI_WINDOW_MIN: '90' }).oiRetentionMs).toBe(100 * 60_000);
    expect(loadConfig({ OI_WINDOW_MIN: '5' }).oiRetentionMs).toBe(60 * 60_000);
  });
});

describe('redactUrl', () => {
  it('hides proxy credentials', () => {
    expect(redactUrl('http://user:secret@10.0.0.1:1080')).toBe('http://***@10.0.0.1:1080');
    expect(redactUrl('http://127.0.0.1:1080')).toBe('http://127.0.0.1:1080');
  });
  it('does not echo something that is not a URL', () => {
    expect(redactUrl('user:secret@host')).toBe('(set)');
  });
});
