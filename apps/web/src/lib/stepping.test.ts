import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isOurArrowKey } from './globalKeys';
import { createStepper } from './stepping';

function setup(order = ['A', 'B', 'C', 'D', 'E'], activeId = 'B') {
  const state = { order, activeId, highlight: null as string | null, preload: null as string | null | undefined, frozen: false, loads: [] as string[], freezes: 0, releases: 0 };
  const stepper = createStepper({
    order: () => state.order,
    activeId: () => state.activeId,
    highlightId: () => state.highlight,
    setHighlight: (id) => (state.highlight = id),
    load: (id) => {
      state.loads.push(id);
      state.activeId = id;
    },
    setPreloadTarget: (id) => (state.preload = id),
    freeze: () => {
      state.frozen = true;
      state.freezes++;
    },
    release: () => {
      state.frozen = false;
      state.releases++;
    },
    isFrozen: () => state.frozen,
  });
  return { stepper, state };
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe('stepper', () => {
  it('a press loads the neighbour at once and warms the coin after it', () => {
    const { stepper, state } = setup();
    stepper.keyDown('ArrowDown', false);
    expect(state.loads).toEqual(['C']);
    expect(state.preload).toBe('D');
    stepper.keyDown('ArrowUp', false);
    stepper.keyDown('ArrowUp', false);
    expect(state.loads).toEqual(['C', 'B', 'A']);
    expect(state.preload).toBeNull(); // nothing above the first row
  });

  it('does not wrap around at the ends', () => {
    const { stepper, state } = setup(['A', 'B', 'C'], 'C');
    stepper.keyDown('ArrowDown', false);
    expect(state.loads).toEqual([]);
    state.activeId = 'A';
    stepper.keyDown('ArrowUp', false);
    expect(state.loads).toEqual([]);
  });

  it('starts at the top when the active coin is not in the list (filtered out)', () => {
    const { stepper, state } = setup(['A', 'B', 'C'], 'ZZZ');
    stepper.keyDown('ArrowDown', false);
    expect(state.loads).toEqual(['A']);
    expect(state.preload).toBe('B');
  });

  it('does nothing with an empty list', () => {
    const { stepper, state } = setup([], 'A');
    stepper.keyDown('ArrowDown', false);
    stepper.keyUp('ArrowDown');
    expect(state.loads).toEqual([]);
    expect(state.freezes).toBe(0);
  });

  it('a held key moves the highlight only, and loads the highlighted coin once on release', () => {
    const { stepper, state } = setup();
    stepper.keyDown('ArrowDown', false); // C loads at once: a single press has no delay
    stepper.keyDown('ArrowDown', true);
    stepper.keyDown('ArrowDown', true);
    expect(state.loads).toEqual(['C']);
    expect(state.highlight).toBe('E');
    stepper.keyDown('ArrowDown', true); // already at the end
    expect(state.highlight).toBe('E');
    stepper.keyUp('ArrowDown');
    expect(state.loads).toEqual(['C', 'E']);
    expect(state.highlight).toBeNull();
    expect(state.preload).toBeNull();
    stepper.keyUp('ArrowDown');
    expect(state.loads).toEqual(['C', 'E']);
  });

  it('warms the next coin in the direction of travel after a held key', () => {
    const { stepper, state } = setup(['A', 'B', 'C', 'D', 'E'], 'E');
    stepper.keyDown('ArrowUp', false);
    stepper.keyDown('ArrowUp', true);
    stepper.keyUp('ArrowUp');
    expect(state.loads).toEqual(['D', 'C']);
    expect(state.preload).toBe('B');
  });

  it('ignores the release of a key that was only tapped, and of other keys', () => {
    const { stepper, state } = setup();
    stepper.keyDown('ArrowDown', false);
    stepper.keyUp('ArrowDown');
    stepper.keyUp('Shift');
    expect(state.loads).toEqual(['C']);
  });

  it('freezes the list order on the first press and releases it 10 s after the last', () => {
    const { stepper, state } = setup();
    stepper.keyDown('ArrowDown', false);
    expect(state.frozen).toBe(true);
    vi.advanceTimersByTime(9000);
    stepper.keyDown('ArrowDown', false);
    expect(state.freezes).toBe(1);
    vi.advanceTimersByTime(9999);
    expect(state.frozen).toBe(true);
    vi.advanceTimersByTime(1);
    expect(state.frozen).toBe(false);
    expect(state.releases).toBe(1);
  });

  it('freezes again after the order was released from outside (sort, search or filter change)', () => {
    const { stepper, state } = setup();
    stepper.keyDown('ArrowDown', false);
    state.frozen = false; // the store released it
    stepper.keyDown('ArrowDown', false);
    expect(state.freezes).toBe(2);
    vi.advanceTimersByTime(10_000);
    expect(state.releases).toBe(1);
  });

  it('after a click the coin below is warmed', () => {
    const { stepper, state } = setup();
    stepper.clicked('C');
    expect(state.preload).toBe('D');
    stepper.clicked('E');
    expect(state.preload).toBeNull();
    stepper.clicked('nope');
    expect(state.preload).toBeNull();
  });

  it('stops its timer on dispose', () => {
    const { stepper, state } = setup();
    stepper.keyDown('ArrowDown', false);
    stepper.dispose();
    vi.advanceTimersByTime(20_000);
    expect(state.releases).toBe(0);
  });
});

describe('isOurArrowKey', () => {
  const el = (html: string) => {
    document.body.innerHTML = html;
    return document.body.querySelector('[data-t]') as HTMLElement;
  };
  const key = (target: EventTarget | null, patch: Partial<KeyboardEvent> = {}) => ({ key: 'ArrowDown', ctrlKey: false, altKey: false, metaKey: false, target, ...patch }) as any;
  afterEach(() => (document.body.innerHTML = ''));

  it.each([
    ['the page body', '<div data-t></div>', true],
    ['a chart', '<div class="pane-canvas"><canvas data-t tabindex="0"></canvas></div>', true],
    ['a button', '<button data-t>x</button>', true],
    ['a watchlist row', '<div role="row" data-t></div>', true],
    ['the search box', '<input type="search" data-t />', false],
    ['a number field', '<input type="number" data-t />', false],
    ['a textarea', '<textarea data-t></textarea>', false],
    ['a select', '<select data-t><option>a</option></select>', false],
    ['editable text', '<div contenteditable="true"><span data-t>x</span></div>', false],
  ])('with focus on %s -> %s', (_name, html, expected) => {
    expect(isOurArrowKey(key(el(html)), document)).toBe(expected);
  });

  it('steps on Up as well as Down, and on nothing else', () => {
    const target = el('<div data-t></div>');
    expect(isOurArrowKey(key(target, { key: 'ArrowUp' }), document)).toBe(true);
    for (const other of ['ArrowLeft', 'ArrowRight', 'Enter', 'j', 'PageDown']) expect(isOurArrowKey(key(target, { key: other }), document)).toBe(false);
  });

  it('stands back while a dialog or a menu is open', () => {
    const target = el('<div data-t></div><form role="dialog"></form>');
    expect(isOurArrowKey(key(target), document)).toBe(false);
    const withMenu = el('<div data-t></div><div role="menu"></div>');
    expect(isOurArrowKey(key(withMenu), document)).toBe(false);
  });

  it('leaves Ctrl, Alt and Meta combinations to the browser', () => {
    const target = el('<div data-t></div>');
    expect(isOurArrowKey(key(target, { ctrlKey: true }), document)).toBe(false);
    expect(isOurArrowKey(key(target, { altKey: true }), document)).toBe(false);
    expect(isOurArrowKey(key(target, { metaKey: true }), document)).toBe(false);
    expect(isOurArrowKey(key(target, { shiftKey: true } as any), document)).toBe(true);
  });

  it('copes with a target that is not an element', () => {
    expect(isOurArrowKey(key(null), document)).toBe(true);
    expect(isOurArrowKey(key(window), document)).toBe(true);
  });
});
