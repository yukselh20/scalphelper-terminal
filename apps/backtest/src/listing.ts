import { ProxyAgent, fetch as undiciFetch } from 'undici';

export const DATA_HOST = 'https://data.binance.vision';
export const BUCKET_LISTING = 'https://s3-ap-northeast-1.amazonaws.com/data.binance.vision';

export type Fetcher = (url: string) => Promise<{ status: number; body: Uint8Array }>;

/** Node fetch, through `HTTPS_PROXY` when it is set (as the server does). */
export function makeFetcher(proxy = process.env.HTTPS_PROXY || process.env.https_proxy): Fetcher {
  const dispatcher = proxy ? new ProxyAgent(proxy) : undefined;
  return async (url) => {
    const res = await undiciFetch(url, dispatcher ? { dispatcher } : {});
    return { status: res.status, body: new Uint8Array(await res.arrayBuffer()) };
  };
}

const tags = (xml: string, tag: string): string[] => [...xml.matchAll(new RegExp(`<${tag}>([^<]*)</${tag}>`, 'g'))].map((m) => m[1]!);

async function listPages(fetch: Fetcher, prefix: string, delimiter: boolean, pick: (xml: string) => string[]): Promise<string[]> {
  const out: string[] = [];
  let marker: string | undefined;
  for (;;) {
    const params = new URLSearchParams({ ...(delimiter ? { delimiter: '/' } : {}), prefix, ...(marker ? { marker } : {}) });
    const res = await fetch(`${BUCKET_LISTING}?${params}`);
    if (res.status !== 200) throw new Error(`bucket listing ${prefix} answered ${res.status}`);
    const xml = new TextDecoder().decode(res.body);
    const items = pick(xml);
    out.push(...items);
    if (tags(xml, 'IsTruncated')[0] !== 'true') return out;
    const next = tags(xml, 'NextMarker')[0] ?? tags(xml, 'Key').at(-1) ?? tags(xml, 'Prefix').at(-1);
    if (!next || next === marker) return out;
    marker = next;
  }
}

/** The "folders" directly under `prefix` (full prefixes ending in `/`). */
export function listPrefixes(fetch: Fetcher, prefix: string): Promise<string[]> {
  return listPages(fetch, prefix, true, commonPrefixes);
}

/** The `<Prefix>` inside each `<CommonPrefixes>` block (the top-level `<Prefix>` echoes the query). */
function commonPrefixes(xml: string): string[] {
  return [...xml.matchAll(/<CommonPrefixes>\s*<Prefix>([^<]*)<\/Prefix>\s*<\/CommonPrefixes>/g)].map((m) => m[1]!);
}

/** Every key under `prefix`. */
export function listKeys(fetch: Fetcher, prefix: string): Promise<string[]> {
  return listPages(fetch, prefix, true, (xml) => tags(xml, 'Key'));
}
