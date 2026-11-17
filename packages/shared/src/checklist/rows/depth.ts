import { missing } from '../missing';
import type { CheckDef } from '../types';

/** '1', '0.21': the band with at most two decimals. */
export const bandText = (bandPct: number) => String(Number(bandPct.toFixed(2)));

/** The 60 s average bid share of the order book within the band: a reading, never a lean. */
export const depth: CheckDef = {
  id: 'depth',
  name: 'Depth',
  role: 'condition',
  inputs: [],
  label: () => 'Depth',
  needs: () => [{ kind: 'depth' }],
  evaluate(data) {
    const absent = missing(data, { kind: 'depth' });
    if (absent) return absent;
    const { avgBidPct, bandPct } = data.depth!;
    const bids = Number(avgBidPct.toFixed(1));
    const side = avgBidPct >= 60 ? 'bid-heavy' : avgBidPct <= 40 ? 'ask-heavy' : 'balanced';
    return { lean: 'neutral', text: `bids ${bids.toFixed(1)} % / asks ${(100 - bids).toFixed(1)} % within ±${bandText(bandPct)} % · 60 s avg · ${side}` };
  },
};
