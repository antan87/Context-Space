import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { focusChatTerminal } from './focusChat.js';

type Held = { isConnected: boolean; closest: (selector: string) => unknown } | null;

/** A page with no DOM: just enough of `document` for the helper, so it runs in the plain test environment. */
function page(initial: Held) {
  const focus = vi.fn();
  const primaryFocus = vi.fn();
  const pane = {
    getClientRects: () => [{}],
    querySelector: (selector: string) => (selector.includes('data-primary="true"') ? { focus: primaryFocus } : { focus }),
  };
  const doc = { activeElement: initial as Held, body: { tag: 'body' }, querySelector: () => pane };
  vi.stubGlobal('CSS', { escape: (value: string) => value });
  vi.stubGlobal('document', doc);
  return { focus, primaryFocus, doc };
}

const element = (closest: unknown = null): NonNullable<Held> => ({ isConnected: true, closest: () => closest });
let frames: Array<() => void> = [];
beforeEach(() => {
  frames = [];
  vi.stubGlobal('requestAnimationFrame', (callback: () => void) => { frames.push(callback); return 1; });
});
afterEach(() => { vi.unstubAllGlobals(); });
const runFrames = () => { while (frames.length) frames.shift()!(); };

describe('focusChatTerminal', () => {
  it('puts the keyboard in the terminal of the selected session, not the first one in the page', () => {
    const { focus, primaryFocus } = page(null);
    focusChatTerminal('demo');
    runFrames();
    expect(primaryFocus).toHaveBeenCalledTimes(1);
    expect(focus).not.toHaveBeenCalled();
  });

  it('does it while the keyboard is still on the button that was pressed', () => {
    const button = element();
    const { primaryFocus, doc } = page(button);
    focusChatTerminal('demo');
    runFrames();
    expect(doc.activeElement).toBe(button);
    expect(primaryFocus).toHaveBeenCalledTimes(1);
  });

  it('leaves the keyboard where the person has put it since, a field or another button', () => {
    const button = element();
    const { focus, primaryFocus, doc } = page(button);
    focusChatTerminal('demo');
    doc.activeElement = element();
    runFrames();
    expect(primaryFocus).not.toHaveBeenCalled();
    expect(focus).not.toHaveBeenCalled();
  });
});
