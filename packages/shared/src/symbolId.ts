const SUFFIX = '_PERP';

export function toSymbolId(binanceSymbol: string): string {
  return `${binanceSymbol}${SUFFIX}`;
}

export function toBinanceSymbol(id: string): string {
  return id.endsWith(SUFFIX) ? id.slice(0, -SUFFIX.length) : id;
}

export function idToSlug(id: string): string {
  return id.toLowerCase().replace(/_/g, '-');
}

export function slugToId(slug: string): string {
  return slug.toUpperCase().replace(/-/g, '_');
}
