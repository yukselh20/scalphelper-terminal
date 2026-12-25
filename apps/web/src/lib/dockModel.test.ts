import type { PanelRecord } from '@scalphelper/shared';
import { describe, expect, it } from 'vitest';
import { arrangementMatches, defaultPlacements, onlyNewPanelsMissing, panelTitle } from './dockModel';

const panel = (id: string, kind: PanelRecord['kind']): PanelRecord => ({ id, kind, linkGroup: kind === 'coinTabs' || kind === 'lists' ? 'main' : null });
const DEFAULT: PanelRecord[] = [panel('coinTabs', 'coinTabs'), panel('lists', 'lists'), panel('marketOverview', 'marketOverview'), panel('news', 'news'), panel('ref-a', 'reference')];

describe('panelTitle', () => {
  it('names each kind', () => {
    expect(DEFAULT.map(panelTitle)).toEqual(['Charts', 'Lists', 'Market Overview', 'News', 'Reference']);
  });
});

describe('defaultPlacements', () => {
  it('lays out the default panels as in the reference image', () => {
    expect(defaultPlacements(DEFAULT)).toEqual([
      { id: 'coinTabs' },
      { id: 'lists', beside: { panel: 'coinTabs', direction: 'right' }, widthPx: 700 },
      { id: 'ref-a', beside: { panel: 'coinTabs', direction: 'below' }, heightRatio: 0.28 },
      { id: 'marketOverview', beside: { panel: 'lists', direction: 'below' } },
      { id: 'news', beside: { panel: 'marketOverview', direction: 'below' } },
    ]);
  });

  it('stacks further reference panels with the first one', () => {
    const panels = [...DEFAULT, panel('ref-b', 'reference'), panel('ref-c', 'reference')];
    const placements = defaultPlacements(panels);
    expect(placements.find((p) => p.id === 'ref-b')).toEqual({ id: 'ref-b', beside: { panel: 'ref-a', direction: 'within' } });
    expect(placements.find((p) => p.id === 'ref-c')).toEqual({ id: 'ref-c', beside: { panel: 'ref-a', direction: 'within' } });
    expect(placements.map((p) => p.id).indexOf('ref-b')).toBeGreaterThan(placements.map((p) => p.id).indexOf('ref-a'));
  });

  it('works without reference panels and without News', () => {
    const panels = [panel('coinTabs', 'coinTabs'), panel('lists', 'lists'), panel('marketOverview', 'marketOverview')];
    expect(defaultPlacements(panels)).toEqual([
      { id: 'coinTabs' },
      { id: 'lists', beside: { panel: 'coinTabs', direction: 'right' }, widthPx: 700 },
      { id: 'marketOverview', beside: { panel: 'lists', direction: 'below' } },
    ]);
  });

  it('puts News below the lists when Market Overview is closed', () => {
    const panels = [panel('coinTabs', 'coinTabs'), panel('lists', 'lists'), panel('news', 'news')];
    expect(defaultPlacements(panels).at(-1)).toEqual({ id: 'news', beside: { panel: 'lists', direction: 'below' } });
  });
});

describe('arrangementMatches', () => {
  it('is true for the same set of panel ids in any order', () => {
    expect(arrangementMatches(DEFAULT, ['news', 'ref-a', 'coinTabs', 'lists', 'marketOverview'])).toBe(true);
  });
  it('is false when a panel is missing or extra', () => {
    expect(arrangementMatches(DEFAULT, ['news', 'coinTabs', 'lists', 'marketOverview'])).toBe(false);
    expect(arrangementMatches(DEFAULT, ['news', 'ref-a', 'coinTabs', 'lists', 'marketOverview', 'ref-gone'])).toBe(false);
  });
});

describe('the Alerts panel', () => {
  const WITH_ALERTS = [...DEFAULT, panel('alerts', 'alerts')];

  it('is titled Alerts and goes as a tab within Market Overview', () => {
    expect(panelTitle(panel('alerts', 'alerts'))).toBe('Alerts');
    expect(defaultPlacements(WITH_ALERTS).find((p) => p.id === 'alerts')).toEqual({ id: 'alerts', beside: { panel: 'marketOverview', direction: 'within' } });
    const ids = defaultPlacements(WITH_ALERTS).map((p) => p.id);
    expect(ids.indexOf('alerts')).toBeGreaterThan(ids.indexOf('marketOverview'));
  });

  it('goes below the lists when Market Overview is closed', () => {
    const panels = WITH_ALERTS.filter((p) => p.kind !== 'marketOverview');
    expect(defaultPlacements(panels).find((p) => p.id === 'alerts')).toEqual({ id: 'alerts', beside: { panel: 'lists', direction: 'below' } });
  });

  it('onlyNewPanelsMissing: a saved arrangement that lacks just the panels of later milestones', () => {
    const saved = DEFAULT.map((p) => p.id);
    expect(onlyNewPanelsMissing(WITH_ALERTS, saved)).toEqual(['alerts']);
    const all = [...WITH_ALERTS, panel('journal', 'journal')];
    expect(onlyNewPanelsMissing(all, saved)).toEqual(['alerts', 'journal']);
    expect(onlyNewPanelsMissing(all, [...saved, 'alerts'])).toEqual(['journal']);
    expect(defaultPlacements(all).at(-1)).toEqual({ id: 'journal', beside: { panel: 'marketOverview', direction: 'within' } });
    expect(panelTitle(panel('journal', 'journal'))).toBe('Journal');
    expect(onlyNewPanelsMissing(WITH_ALERTS, [...saved, 'alerts'])).toBeNull();
    expect(onlyNewPanelsMissing(WITH_ALERTS, saved.filter((id) => id !== 'news'))).toBeNull();
    expect(onlyNewPanelsMissing(WITH_ALERTS, [...saved, 'ref-x'])).toBeNull();
  });
});
