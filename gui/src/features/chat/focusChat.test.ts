import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { focusWorkspaceChat } from './focusChat.js';

type Held = { isConnected: boolean; closest: (selector: string) => unknown } | null;

/** A page with no DOM: just enough of `document` for the helper, so it runs in the plain test environment. */
function page(initial: Held, options: { hasComposer?: boolean } = {}) {
  const focus = vi.fn();
  const primaryFocus = vi.fn();
  const composerFocus = vi.fn();
  const visible = (fn: ReturnType<typeof vi.fn>) => ({ focus: fn, getClientRects: () => [{}] });
  const hidden = (fn: ReturnType<typeof vi.fn>) => ({ focus: fn, getClientRects: () => [] });
  const pane = {
    getClientRects: () => [{}],
    querySelector: (selector: string) => {
      if (selector === '[data-conversation-composer]') return options.hasComposer ? visible(composerFocus) : null;
      return selector.includes('data-primary="true"') ? visible(primaryFocus) : visible(focus);
    },
    querySelectorAll: (selector: string) => {
      if (selector.includes('data-primary="true"')) return [hidden(focus), visible(primaryFocus)];
      return [visible(focus)];
    },
  };
  const doc = { activeElement: initial as Held, body: { tag: 'body' }, querySelector: () => pane };
  vi.stubGlobal('CSS', { escape: (value: string) => value });
  vi.stubGlobal('document', doc);
  return { focus, primaryFocus, composerFocus, doc };
}

const element = (closest: unknown = null): NonNullable<Held> => ({ isConnected: true, closest: () => closest });
let frames: Array<() => void> = [];
beforeEach(() => {
  frames = [];
  vi.stubGlobal('requestAnimationFrame', (callback: () => void) => { frames.push(callback); return 1; });
});
afterEach(() => { vi.unstubAllGlobals(); });
const runFrames = () => { while (frames.length) frames.shift()!(); };

describe('focusWorkspaceChat', () => {
  it('prefers the visible conversation composer when present', () => {
    const { composerFocus, primaryFocus } = page(null, { hasComposer: true });
    focusWorkspaceChat('demo');
    runFrames();
    expect(composerFocus).toHaveBeenCalledTimes(1);
    expect(primaryFocus).not.toHaveBeenCalled();
  });

  it('puts the keyboard in the visible target of the selected session, skipping hidden ones', () => {
    const { focus, primaryFocus } = page(null);
    focusWorkspaceChat('demo');
    runFrames();
    expect(primaryFocus).toHaveBeenCalledTimes(1);
    expect(focus).not.toHaveBeenCalled();
  });

  it('does it while the keyboard is still on the button that was pressed', () => {
    const button = element();
    const { primaryFocus, doc } = page(button);
    focusWorkspaceChat('demo');
    runFrames();
    expect(doc.activeElement).toBe(button);
    expect(primaryFocus).toHaveBeenCalledTimes(1);
  });

  it('leaves the keyboard where the person has put it since, a field or another button', () => {
    const button = element();
    const { focus, primaryFocus, doc } = page(button);
    focusWorkspaceChat('demo');
    doc.activeElement = element();
    runFrames();
    expect(primaryFocus).not.toHaveBeenCalled();
    expect(focus).not.toHaveBeenCalled();
  });
});
