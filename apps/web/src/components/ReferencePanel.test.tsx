import { activeLayout, defaultWorkspaceFile } from '@scalphelper/shared';
import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { containingBarTime, createCrosshairHub, type CrosshairHub } from '../lib/crosshair';
import { createTabsStore } from '../stores/tabsStore';
import { ReferencePanel } from './ReferencePanel';

// The real ChartPane needs a canvas; this one records its props and joins the hub as ChartPane does.
const seen = vi.hoisted(() => ({ props: [] as any[], setCrosshair: vi.fn() }));
vi.mock('./ChartPane', async () => {
  const React = await import('react');
  return {
    ChartPane: (props: any) => {
      seen.props.push(props);
      React.useEffect(() => {
        props.crosshair.register(props.paneId, { tf: props.tf, setCrosshair: seen.setCrosshair });
        return () => props.crosshair.unregister(props.paneId);
      }, [props.paneId, props.tf, props.crosshair]);
      return null;
    },
  };
});

beforeEach(() => {
  seen.props = [];
  seen.setCrosshair.mockClear();
});
afterEach(cleanup);

function setup(hub: CrosshairHub = createCrosshairHub()) {
  const store = createTabsStore({ onChange: () => {} });
  let n = 0;
  store.getState().hydrate(defaultWorkspaceFile(() => `id${++n}`));
  const record = activeLayout(store.getState().file).state.reference[0]!;
  render(<ReferencePanel store={store} panelId={record.panelId} epoch={3} crosshair={hub} />);
  return { store, record, hub, last: () => seen.props.at(-1) };
}

describe('ReferencePanel', () => {
  it('shows its record in one chart pane, in the reference lane, on the hub it was given', () => {
    const hub = createCrosshairHub();
    const { record, last } = setup(hub);
    expect(last()).toMatchObject({ paneId: record.pane.id, symbolId: 'BTCUSDT_PERP', tf: '1d', indicators: record.pane.indicators, canRemove: false, lane: 'reference', epoch: 3 });
    expect(last().crosshair).toBe(hub);
  });

  it('changes its symbol from its own header', () => {
    const { store, last } = setup();
    act(() => last().onPickSymbol('ETHUSDT_PERP'));
    expect(activeLayout(store.getState().file).state.reference[0]!.symbolId).toBe('ETHUSDT_PERP');
    expect(last().symbolId).toBe('ETHUSDT_PERP');
    expect(store.getState().workspace.tabs[0]!.symbolId).not.toBe('ETHUSDT_PERP');
  });

  it('is not moved by a coin loaded in the tabs', () => {
    const { store, last } = setup();
    act(() => store.getState().loadCoin('SOLUSDT_PERP'));
    expect(last().symbolId).toBe('BTCUSDT_PERP');
  });

  describe('crosshair, synced by time with the coin panes', () => {
    const t = 1_763_300_000; // 2025-11-16 13:33:20 UTC

    it('a coin pane hover shows on the reference chart at the start of the containing day', () => {
      const { hub } = setup();
      hub.register('coin-1m', { tf: '1m', setCrosshair: vi.fn() });
      hub.moved('coin-1m', t);
      expect(seen.setCrosshair).toHaveBeenCalledWith(containingBarTime(t, '1d'));
      expect(containingBarTime(t, '1d')).toBe(1_763_251_200);
    });

    it('a reference hover reaches the coin panes', () => {
      const { hub, record } = setup();
      const coin = vi.fn();
      hub.register('coin-5m', { tf: '5m', setCrosshair: coin });
      hub.moved(record.pane.id, t);
      expect(coin).toHaveBeenCalledWith(containingBarTime(t, '5m'));
      expect(seen.setCrosshair).not.toHaveBeenCalled();
    });

    it('leaving either clears the other', () => {
      const { hub, record } = setup();
      const coin = vi.fn();
      hub.register('coin-1m', { tf: '1m', setCrosshair: coin });
      hub.moved('coin-1m', null);
      expect(seen.setCrosshair).toHaveBeenCalledWith(null);
      hub.moved(record.pane.id, null);
      expect(coin).toHaveBeenCalledWith(null);
    });
  });
});
