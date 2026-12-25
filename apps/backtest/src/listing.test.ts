import { describe, expect, it } from 'vitest';
import { listKeys, listPrefixes, type Fetcher } from './listing';

const xml = (body: string, truncated: boolean, next?: string) =>
  new TextEncoder().encode(`<?xml version="1.0"?><ListBucketResult><IsTruncated>${truncated}</IsTruncated>${next ? `<NextMarker>${next}</NextMarker>` : ''}${body}</ListBucketResult>`);

describe('listing', () => {
  it('follows the pages of a prefix listing', async () => {
    const urls: string[] = [];
    const fetch: Fetcher = async (url) => {
      urls.push(url);
      return url.includes('marker=')
        ? { status: 200, body: xml('<CommonPrefixes><Prefix>p/ETHUSDT/</Prefix></CommonPrefixes>', false) }
        : { status: 200, body: xml('<CommonPrefixes><Prefix>p/BTCUSDT/</Prefix></CommonPrefixes>', true, 'p/BTCUSDT/') };
    };
    expect(await listPrefixes(fetch, 'p/')).toEqual(['p/BTCUSDT/', 'p/ETHUSDT/']);
    expect(urls[0]).toContain('delimiter=%2F');
    expect(urls[1]).toContain('marker=p%2FBTCUSDT%2F');
  });

  it('lists keys, using the last key as the marker when there is no NextMarker', async () => {
    const fetch: Fetcher = async (url) =>
      url.includes('marker=')
        ? { status: 200, body: xml('<Contents><Key>p/b.zip</Key></Contents>', false) }
        : { status: 200, body: xml('<Contents><Key>p/a.zip</Key></Contents><Contents><Key>p/a.zip.CHECKSUM</Key></Contents>', true) };
    expect(await listKeys(fetch, 'p/')).toEqual(['p/a.zip', 'p/a.zip.CHECKSUM', 'p/b.zip']);
  });

  it('a failed listing throws', async () => {
    const fetch: Fetcher = async () => ({ status: 503, body: new Uint8Array() });
    await expect(listPrefixes(fetch, 'p/')).rejects.toThrow(/503/);
  });
});
