import { afterEach, describe, expect, it, vi } from 'vitest';
import { installGlobalStepping } from './globalKeys';

function setup() {
  const stepper = { keyDown: vi.fn(), keyUp: vi.fn() };
  const dispose = installGlobalStepping(window, stepper);
  return { stepper, dispose };
}

function press(target: Element, init: KeyboardEventInit, type: 'keydown' | 'keyup' = 'keydown'): KeyboardEvent {
  const event = new KeyboardEvent(type, { bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(event);
  return event;
}

function add<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string> = {}): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  document.body.appendChild(el);
  return el;
}

let cleanup: (() => void) | null = null;
afterEach(() => {
  cleanup?.();
  cleanup = null;
  document.body.innerHTML = '';
});

describe('installGlobalStepping', () => {
  it('steps on Down with the focus on a chart, and keeps the page from scrolling', () => {
    const { stepper, dispose } = setup();
    cleanup = dispose;
    const chart = add('div', { class: 'pane-canvas' });
    const event = press(chart, { key: 'ArrowDown' });
    expect(stepper.keyDown).toHaveBeenCalledWith('ArrowDown', false);
    expect(event.defaultPrevented).toBe(true);
  });

  it('steps with the focus on the page body and on a button', () => {
    const { stepper, dispose } = setup();
    cleanup = dispose;
    press(document.body, { key: 'ArrowUp' });
    press(add('button'), { key: 'ArrowDown' });
    expect(stepper.keyDown.mock.calls).toEqual([
      ['ArrowUp', false],
      ['ArrowDown', false],
    ]);
  });

  it('leaves the key alone in the search box and in a textarea', () => {
    const { stepper, dispose } = setup();
    cleanup = dispose;
    const a = press(add('input', { type: 'search' }), { key: 'ArrowDown' });
    const b = press(add('textarea'), { key: 'ArrowUp' });
    expect(stepper.keyDown).not.toHaveBeenCalled();
    expect(a.defaultPrevented).toBe(false);
    expect(b.defaultPrevented).toBe(false);
  });

  it('leaves the key alone while a dialog is open, and with Ctrl held', () => {
    const { stepper, dispose } = setup();
    cleanup = dispose;
    const chart = add('div');
    expect(press(chart, { key: 'ArrowDown', ctrlKey: true }).defaultPrevented).toBe(false);
    add('div', { role: 'dialog' });
    expect(press(chart, { key: 'ArrowDown' }).defaultPrevented).toBe(false);
    expect(stepper.keyDown).not.toHaveBeenCalled();
  });

  it('says when a key press is a repeat of a held key', () => {
    const { stepper, dispose } = setup();
    cleanup = dispose;
    press(document.body, { key: 'ArrowDown', repeat: true });
    expect(stepper.keyDown).toHaveBeenCalledWith('ArrowDown', true);
  });

  it('passes key releases on, wherever the focus is', () => {
    const { stepper, dispose } = setup();
    cleanup = dispose;
    press(add('input'), { key: 'ArrowDown' }, 'keyup');
    expect(stepper.keyUp).toHaveBeenCalledWith('ArrowDown');
  });

  it('ignores other keys', () => {
    const { stepper, dispose } = setup();
    cleanup = dispose;
    expect(press(document.body, { key: 'ArrowLeft' }).defaultPrevented).toBe(false);
    expect(press(document.body, { key: 'a' }).defaultPrevented).toBe(false);
    expect(stepper.keyDown).not.toHaveBeenCalled();
  });

  it('stops listening when disposed', () => {
    const { stepper, dispose } = setup();
    dispose();
    press(document.body, { key: 'ArrowDown' });
    press(document.body, { key: 'ArrowDown' }, 'keyup');
    expect(stepper.keyDown).not.toHaveBeenCalled();
    expect(stepper.keyUp).not.toHaveBeenCalled();
  });
});
