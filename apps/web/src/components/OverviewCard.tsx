import { formatCompact, formatPrice, splitMultiplier, toBinanceSymbol, type Fundamentals, type Need, type RatioPoint } from '@scalphelper/shared';
import type { ChecklistFeed } from '../lib/checklistData';
import { useNow } from '../lib/useNow';
import { isDepthStale, useOverviewStore } from '../stores/overviewStore';
import { useWatchlistStore } from '../stores/watchlistStore';
import { RatioBar } from './RatioBar';

/** What the card reads through checklistData, even when the rows that use them are removed. */
export const CARD_NEEDS: Need[] = [
  { kind: 'ratio', ratio: 'longShort', period: '5m' },
  { kind: 'ratio', ratio: 'topTraders', period: '5m' },
  { kind: 'ratio', ratio: 'exposure', period: '5m' },
  { kind: 'depth' },
];

/** A ratio point older than this is dimmed: Binance has not published for a while. */
const STALE_RATIO_MS = 15 * 60_000;
/** CoinGecko figures older than this are dimmed. */
const STALE_FUNDAMENTALS_MS = 2 * 60 * 60_000;

const pad = (n: number) => String(n).padStart(2, '0');
/** 'in 00:34:07'; '–' when the time has passed or is unknown. */
function countdown(target: number | null, now: number): string {
  if (target == null || target <= now) return '–';
  const s = Math.floor((target - now) / 1000);
  return `in ${pad(Math.floor(s / 3600))}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}`;
}
/** '−0.104 %': three decimals with a real minus sign. */
const rate3 = (value: number) => `${value < 0 ? '−' : ''}${Math.abs(value).toFixed(3)} %`;
/** '−1.2 %', '+33.5 %'. */
const signed1 = (value: number) => `${value > 0 ? '+' : value < 0 ? '−' : ''}${Math.abs(value).toFixed(1)} %`;
const usd = (value: number | null) => (value == null ? '–' : `$${formatCompact(value, 4)}`);
const timeUtc = (t: number) => `${new Date(t).toISOString().slice(11, 16)} UTC`;
/** '1h', '15 min'. */
const span = (points: number) => (points * 5) % 60 === 0 ? `${(points * 5) / 60}h` : `${points * 5} min`;
/** The host name of an http(s) URL; null for anything else. */
function hostOf(url: string | null): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.hostname.replace(/^www\./, '') : null;
  } catch {
    return null;
  }
}

function Fundamentals({ record, asset, now }: { record: Fundamentals | undefined; asset: string; now: number }) {
  if (!record) return <p className="overview-fundamentals muted">no CoinGecko data</p>;
  const supply = (value: number | null) => (value == null ? '–' : `${formatCompact(value)} ${asset}`);
  const host = hostOf(record.website);
  const ageMin = Math.max(0, Math.floor((now - record.updatedAt) / 60_000));
  const old = now - record.updatedAt > STALE_FUNDAMENTALS_MS;
  const ratio = record.volume24h != null && record.marketCap ? `${((record.volume24h / record.marketCap) * 100).toFixed(1)} %` : '–';
  const change = record.marketCapChgPct;
  return (
    <div className={old ? 'overview-fundamentals dim' : 'overview-fundamentals'}>
      <dl>
        <dt>Market cap</dt>
        <dd>
          {usd(record.marketCap)}
          {change != null && <span className={change >= 0 ? 'up' : 'down'}> {change >= 0 ? '▲' : '▼'} {Math.abs(change).toFixed(1)} %</span>}
        </dd>
        <dt>Volume 24h</dt>
        <dd>{usd(record.volume24h)}</dd>
        <dt>Vol / mcap</dt>
        <dd>{ratio}</dd>
        <dt>FDV</dt>
        <dd>{usd(record.fdv)}</dd>
        <dt>Circulating</dt>
        <dd>{supply(record.circulating)}</dd>
        <dt>Max supply</dt>
        <dd>{supply(record.max)}</dd>
        <dt>Total</dt>
        <dd>{supply(record.total)}</dd>
        <dt>Website</dt>
        <dd>
          {host ? (
            <a href={record.website!} target="_blank" rel="noopener noreferrer">
              {host} ↗
            </a>
          ) : (
            '–'
          )}
        </dd>
      </dl>
      <div className="overview-age muted">CoinGecko · {ageMin} min ago</div>
    </div>
  );
}

/**
 * The top of the Market Overview panel for the active coin: header from the watchlist (same frame
 * as the switch, no request), four positioning bars, and CoinGecko fundamentals. Bars and spot are
 * empty until data for this very coin has arrived; another coin's numbers are never shown.
 */
export function OverviewCard({ activeId, feed, exposurePoints }: { activeId: string; feed: ChecklistFeed; exposurePoints: number }) {
  const now = useNow(1000);
  const row = useWatchlistStore((s) => s.rows[activeId] ?? null);
  const symbol = useWatchlistStore((s) => s.symbols[activeId] ?? null);
  const oiWindowMin = useWatchlistStore((s) => s.oiWindowMin);
  const received = useOverviewStore((s) => (s.depth?.symbol === activeId ? s.depth : null));
  const depthStale = received !== null && isDepthStale(received.receivedAt, now);
  const depth = received && !depthStale ? received.reading : null;
  const spot = useOverviewStore((s) => (s.spot?.symbol === activeId ? s.spot : null));
  const record = useOverviewStore((s) => (symbol ? s.fundamentals[symbol.base] : undefined));

  const decimals = symbol?.priceDecimals ?? 4;
  const { asset, multiplier } = splitMultiplier(symbol?.base ?? '');
  const ratios = feed.symbolId === activeId ? feed.ratios : {};
  const newest = (key: string): RatioPoint | null => ratios[key]?.at(-1) ?? null;
  const share = (p: RatioPoint | null) => (p && p.long + p.short > 0 ? (p.long / (p.long + p.short)) * 100 : null);
  const isOld = (p: RatioPoint | null) => p !== null && now - p.t > STALE_RATIO_MS;
  const longShort = newest('longShort:5m');
  const topTraders = newest('topTraders:5m');
  const flows = (ratios['exposure:5m'] ?? []).slice(-exposurePoints);
  const flowLong = flows.reduce((sum, p) => sum + p.long, 0);
  const flowShort = flows.reduce((sum, p) => sum + p.short, 0);
  const exposure = flows.length > 0 && flowLong + flowShort > 0 ? (flowLong / (flowLong + flowShort)) * 100 : null;
  const exposureLast = flows.at(-1) ?? null;

  const spotText = !spot ? '…' : spot.price === null ? 'no spot market' : `Spot ${multiplier !== 1 ? `×${multiplier} ` : ''}${formatPrice(spot.price, decimals)}`;
  const hours = symbol?.fundingIntervalHours;
  const oiChg = row?.oiChgPct ?? null;

  return (
    <div className="overview-card">
      <div className="overview-header">
        <div className="overview-coin">
          <div className="overview-name">
            <strong>{toBinanceSymbol(activeId)}</strong>
            {record && (
              <span className="muted">
                {' '}
                {record.name}
                {record.category ? ` · ${record.category}` : ''}
              </span>
            )}
          </div>
          <div className="overview-price">{formatPrice(row?.price ?? null, decimals)}</div>
          <div className="overview-spot muted">{symbol?.kind === 'tradfi' ? 'no spot market' : spotText}</div>
        </div>
        <div className="overview-funding">
          <div className="muted">Funding{hours ? ` (${hours}h)` : ''}</div>
          <div>{row?.fundingRate == null ? '–' : rate3(row.fundingRate)}</div>
          <div className="muted">{countdown(row?.nextFundingTime ?? null, now)}</div>
        </div>
      </div>
      <div className="overview-oi">
        <span className="ratio-bar-label">Open interest</span>
        <span>{usd(row?.oiUsd ?? null)}</span>
        {oiChg != null && (
          <span className={oiChg >= 0 ? 'up' : 'down'}>
            {oiChg >= 0 ? '▲' : '▼'} {signed1(oiChg)} / {oiWindowMin}m
          </span>
        )}
      </div>
      <div className="overview-bars">
        <RatioBar
          label="Order book"
          left="B"
          right="A"
          leftPct={depth?.bidPct ?? null}
          note={depth ? `±${Number(depth.bandPct.toFixed(2))} %` : depthStale ? 'stale' : ''}
          title={
            depth
              ? `Share of order book value within ±${Number(depth.bandPct.toFixed(2))} % of mid that is bids · ${timeUtc(depth.t)}`
              : depthStale
                ? 'Order book: no reading for over 3 s'
                : 'Order book: waiting for data'
          }
        />
        <RatioBar
          label="Long/short"
          left="L"
          right="S"
          leftPct={share(longShort)}
          dim={isOld(longShort)}
          title={longShort ? `Share of accounts net long · ${timeUtc(longShort.t)}` : 'Long/short: waiting for data'}
        />
        <RatioBar
          label="Top traders"
          left="L"
          right="S"
          leftPct={share(topTraders)}
          dim={isOld(topTraders)}
          title={topTraders ? `Share of top-trader position size that is long · ${timeUtc(topTraders.t)}` : 'Top traders: waiting for data'}
        />
        <RatioBar
          label="Exposure"
          left="L"
          right="S"
          leftPct={exposure}
          note={flows.length > 0 ? span(flows.length) : ''}
          dim={isOld(exposureLast)}
          title={exposureLast ? `Long-side share of taker volume over the last ${span(flows.length)} · ${timeUtc(exposureLast.t)}` : 'Exposure: waiting for data'}
        />
      </div>
      {symbol?.kind !== 'tradfi' && <Fundamentals record={record} asset={asset} now={now} />}
    </div>
  );
}
