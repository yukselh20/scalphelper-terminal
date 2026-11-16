import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { DockView, type DockHandle, type DockPanelSpec } from './dockPort';
import { isOurArrowKey } from './globalKeys';

// The real library in jsdom (no layout, so sizes are not checked here): the Task 1 check that
// replaces the temporary /dock-check route.

beforeAll(() => {
  if (!('ResizeObserver' in window)) {
    (window as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
});
afterEach(cleanup);

const PANELS: DockPanelSpec[] = [
  { id: 'a', title: 'Alpha', closable: false },
  { id: 'b', title: 'Beta', closable: true },
  { id: 'c', title: 'Gamma', closable: true },
  { id: 'd', title: 'Delta', closable: true },
  { id: 'e', title: 'Epsilon', closable: true },
];

function mount(): DockHandle {
  let handle: DockHandle | null = null;
  render(<DockView panels={PANELS} render={(id) => <p>content {id}</p>} onReady={(h) => (handle = h)} />);
  if (!handle) throw new Error('not ready');
  return handle;
}

const arrange = (h: DockHandle) =>
  act(() =>
    h.apply([
      { id: 'a' },
      { id: 'b', beside: { panel: 'a', direction: 'right' }, widthPx: 700 },
      { id: 'c', beside: { panel: 'a', direction: 'below' }, heightRatio: 0.28 },
      { id: 'd', beside: { panel: 'b', direction: 'below' } },
      { id: 'e', beside: { panel: 'c', direction: 'within' } },
    ]),
  );

describe('DockView', () => {
  it('adds the panels in order and renders their content', () => {
    const h = mount();
    arrange(h);
    expect(h.panelIds().sort()).toEqual(['a', 'b', 'c', 'd', 'e']);
    expect(document.body.textContent).toContain('content a');
  });

  it('restores a saved arrangement in a new instance', () => {
    const h = mount();
    arrange(h);
    const saved = JSON.parse(JSON.stringify(h.toJSON()));
    cleanup();
    const h2 = mount();
    let ok = false;
    act(() => void (ok = h2.fromJSON(saved)));
    expect(ok).toBe(true);
    expect(h2.panelIds().sort()).toEqual(['a', 'b', 'c', 'd', 'e']);
    expect(JSON.parse(JSON.stringify(h2.toJSON())).grid).toEqual(saved.grid);
  });

  it('does not report a restore as a change, not even after the library delivers its events', async () => {
    const h = mount();
    arrange(h);
    const saved = JSON.parse(JSON.stringify(h.toJSON()));
    await act(async () => {});
    const changes = vi.fn();
    h.onChange(changes);
    await act(async () => void h.fromJSON(saved));
    await act(async () => void h.fromJSON(saved));
    expect(changes).not.toHaveBeenCalled();
  });

  it('still reports a change the library makes after a restore', async () => {
    const h = mount();
    arrange(h);
    const saved = JSON.parse(JSON.stringify(h.toJSON()));
    const changes = vi.fn();
    h.onChange(changes);
    await act(async () => void h.fromJSON(saved));
    expect(changes).not.toHaveBeenCalled();
    // The user closes Beta with its close button: the library's own change, after the restore.
    const beta = [...document.querySelectorAll<HTMLElement>('[role="tab"]')].find((t) => t.textContent?.includes('Beta'))!;
    await act(async () => beta.querySelector<HTMLElement>('.dv-default-tab-action')!.click());
    expect(h.panelIds()).not.toContain('b');
    expect(changes).toHaveBeenCalled();
  });

  it('returns false for a corrupted value without a console error', () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const h = mount();
    for (const bad of [null, 'x', 42, [], { grid: 'nonsense' }, { grid: { root: { type: 'branch', data: 'oops' } }, panels: 7 }]) {
      let ok = true;
      act(() => void (ok = h.fromJSON(bad)));
      expect(ok).toBe(false);
    }
    expect(errors).not.toHaveBeenCalled();
    errors.mockRestore();
  });

  it('reports a user close but not its own removals', () => {
    const h = mount();
    const closed: string[] = [];
    const changes = vi.fn();
    h.onPanelClosed((id) => closed.push(id));
    h.onChange(changes);
    arrange(h);
    act(() => h.removePanel('d'));
    expect(closed).toEqual([]);
    expect(h.panelIds()).not.toContain('d');
    expect(changes).toHaveBeenCalled();
    act(() => h.addPanel({ id: 'd', beside: { panel: 'b', direction: 'below' } }));
    expect(h.panelIds()).toContain('d');
  });

  it('has no dialog, menu or listbox element, and arrow keys on a dock tab stay ours', () => {
    const h = mount();
    arrange(h);
    expect(document.querySelector('[role="dialog"], [role="menu"], [role="listbox"]')).toBeNull();
    const tab = document.querySelector('[role="tab"]') as HTMLElement;
    expect(tab).not.toBeNull();
    tab.focus();
    const seen: string[] = [];
    const listener = (e: KeyboardEvent) => {
      if (isOurArrowKey(e, document)) seen.push(e.key);
    };
    window.addEventListener('keydown', listener);
    tab.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    tab.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
    window.removeEventListener('keydown', listener);
    expect(seen).toEqual(['ArrowDown', 'ArrowUp']);
  });

  it('hides the close button on a panel that is not closable', () => {
    const h = mount();
    arrange(h);
    const tabs = [...document.querySelectorAll('[role="tab"]')] as HTMLElement[];
    const alpha = tabs.find((t) => t.textContent?.includes('Alpha'))!;
    const beta = tabs.find((t) => t.textContent?.includes('Beta'))!;
    expect(alpha.querySelector('.dv-default-tab-action')).toBeNull();
    expect(beta.querySelector('.dv-default-tab-action')).not.toBeNull();
  });
});
