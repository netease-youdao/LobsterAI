import { afterEach, describe, expect, test, vi } from 'vitest';

import { observeWordPanelBounds } from './wordPanelBounds';

afterEach(() => vi.unstubAllGlobals());

function arrange(covered = false) {
  let width = 400;
  let obstructed = covered;
  let resize: () => void;
  let mutation: () => void;
  const frames = new Map<number, () => void>();
  const bounds = () => ({ left: 40, right: 40 + width, top: 40, bottom: 340, height: 300 });
  const element = {
    getBoundingClientRect: bounds,
    closest: () => null,
    contains: (node: unknown): boolean => node === element,
    getAnimations: () => [],
  };
  const overlay = {
    getBoundingClientRect: () => ({ left: 80, right: 96, top: 80, bottom: 96 }),
    contains: (node: unknown): boolean => node === overlay,
  };
  const disconnect = vi.fn();
  vi.stubGlobal('document', {
    body: {},
    querySelectorAll: () => obstructed ? [overlay] : [],
    elementFromPoint: (x: number, y: number) => obstructed && x === 88 && y === 88 ? overlay : element,
  });
  vi.stubGlobal('window', { addEventListener: vi.fn(), removeEventListener: vi.fn() });
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) { resize = callback; }
    observe() {}
    disconnect = disconnect;
  });
  vi.stubGlobal('MutationObserver', class {
    constructor(callback: () => void) { mutation = callback; }
    observe() {}
    disconnect = disconnect;
  });
  let id = 0;
  vi.stubGlobal('requestAnimationFrame', (fn: () => void) => { frames.set(++id, fn); return id; });
  vi.stubGlobal('cancelAnimationFrame', (key: number) => frames.delete(key));
  const send = vi.fn();
  const stop = observeWordPanelBounds(element as unknown as HTMLElement, send);
  return {
    send, stop, disconnect, frames,
    resize: (next: number) => { width = next; resize(); },
    cover: (next: boolean) => { obstructed = next; mutation(); },
    paint: () => {
      const callbacks = [...frames.values()];
      frames.clear();
      callbacks.forEach(fn => fn());
    },
  };
}

describe('Word native panel placement', () => {
  test('measures on mount, coalesces subsequent resizes and drops pending work on close', () => {
    const panel = arrange();
    expect(panel.send).toHaveBeenCalledWith({ x: 40, y: 40, width: 400, height: 300 });
    expect(panel.frames.size).toBe(0);
    panel.resize(500);
    panel.resize(600);
    expect(panel.frames.size).toBe(1);
    panel.paint();
    expect(panel.send).toHaveBeenLastCalledWith({ x: 40, y: 40, width: 600, height: 300 });
    panel.resize(600);
    panel.paint();
    panel.resize(700);
    panel.stop();
    panel.paint();
    expect(panel.send).toHaveBeenCalledTimes(2);
    expect(panel.disconnect).toHaveBeenCalledTimes(2);
  });

  test('keeps the native view hidden behind a small dialog even on its first commit', () => {
    const panel = arrange(true);
    expect(panel.send).toHaveBeenCalledWith(null);
    panel.cover(false);
    panel.paint();
    expect(panel.send).toHaveBeenLastCalledWith({ x: 40, y: 40, width: 400, height: 300 });
    panel.cover(true);
    panel.paint();
    expect(panel.send).toHaveBeenLastCalledWith(null);
    panel.stop();
  });
});
