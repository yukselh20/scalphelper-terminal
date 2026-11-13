export interface RequestFacts {
  host: string | undefined;
  origin: string | undefined;
  secFetchSite: string | undefined;
  method: string;
}

/** 'Example.com:8787' -> 'example.com'; '[::1]:80' -> '[::1]'. */
function hostname(host: string): string {
  const lower = host.trim().toLowerCase();
  if (lower.startsWith('[')) return lower.slice(0, lower.indexOf(']') + 1);
  const colon = lower.lastIndexOf(':');
  return colon === -1 ? lower : lower.slice(0, colon);
}

/**
 * Decides whether a request may use the API, for REST and /ws alike, so that a web page on another
 * site open in the same browser can neither read market data through us nor make us call Binance.
 *
 * `ownHostnames` are the names this server is reached by directly (127.0.0.1, localhost). The Host
 * header must be one of them or the host of an allowed origin (the dev proxy forwards the browser's
 * Host): a DNS-rebinding page reaches us under its own name and is refused here.
 */
export function makeOriginCheck(allowedOrigins: string[], ownHostnames: string[]) {
  const origins = new Set(allowedOrigins);
  const hosts = new Set(ownHostnames.map((h) => h.toLowerCase()));
  for (const origin of allowedOrigins) {
    try {
      hosts.add(new URL(origin).hostname.toLowerCase());
    } catch {
      // Not a URL: it can never match an Origin header either.
    }
  }
  const hostOk = (facts: RequestFacts) => typeof facts.host === 'string' && hosts.has(hostname(facts.host));
  const originOk = (facts: RequestFacts) => typeof facts.origin === 'string' && origins.has(facts.origin);

  return {
    rest(facts: RequestFacts): boolean {
      if (!hostOk(facts)) return false;
      if (facts.origin !== undefined) return originOk(facts);
      const method = facts.method.toUpperCase();
      if (method !== 'GET' && method !== 'HEAD') return false;
      // Browsers leave Origin off same-origin GETs, and off <img>/<script> loads from other sites.
      // Fetch metadata tells the two apart. A client that sends neither is not a web page.
      if (facts.secFetchSite !== undefined) return facts.secFetchSite === 'same-origin' || facts.secFetchSite === 'none';
      return true;
    },
    /** A WebSocket can be opened by any page, so here an allowed Origin is always required. */
    ws(facts: RequestFacts): boolean {
      return hostOk(facts) && originOk(facts);
    },
  };
}
