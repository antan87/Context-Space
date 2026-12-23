import { afterEach, describe, expect, it } from 'vitest';
import { describeTrailFocus, findTrailFocus } from './boardTrailFocus.js';

let canvas: HTMLElement | undefined;
function draw(html: string): HTMLElement {
  canvas?.remove();
  canvas = document.createElement('div');
  canvas.innerHTML = html;
  document.body.append(canvas);
  return canvas;
}
afterEach(() => { canvas?.remove(); canvas = undefined; });

const node = (id: string, html: string) => `<div class="react-flow__node" data-id="${id}">${html}</div>`;
/** Leaves from the control with `data-from`, draws everything anew, and says which control is found: its `data-name`. */
function leaveAndReturn(html: string, redrawn = html): string | undefined {
  const focus = describeTrailFocus(draw(html).querySelector<HTMLElement>('[data-from]'))!;
  return findTrailFocus(focus, draw(redrawn))?.dataset.name;
}

describe('the control a jump was made from', () => {
  it('is found again by its label, in its own card', () => {
    const card = (id: string, from = '') => node(id, `<button aria-label="Open" data-name="${id}" ${from}>Open</button>`);
    expect(leaveAndReturn(card('a') + card('b', 'data-from'))).toBe('b');
  });

  it('is found again as the same count of the same Area', () => {
    const counts = (area: string, from = '') => node(area, `<button data-count-kind="waiting" data-name="${area} waiting" ${from}>2</button><button data-count-kind="question" data-name="${area} question">1</button>`);
    expect(leaveAndReturn(counts('one') + counts('two', 'data-from'))).toBe('two waiting');
  });

  it('is found again as a link by its words, and in the index by its entry', () => {
    expect(leaveAndReturn(node('a', '<a href="#x" data-name="notes" data-from>Notes</a>'))).toBe('notes');
    expect(leaveAndReturn('<button data-nav-item="step:1" data-name="first">1</button><button data-nav-item="step:2" data-name="second" data-from>2</button>')).toBe('second');
  });

  it('is found in its card\'s new place when the card moved, and by its test id when it has no label', () => {
    const open = '<button aria-label="Open &quot;Plan&quot;" data-name="plan" data-from>Open</button>';
    expect(leaveAndReturn(node('a', open), `<p>New</p>${node('b', '<button data-name="other">Other</button>')}${node('a', open)}`)).toBe('plan');
    expect(leaveAndReturn('<button data-testid="board-history-button" data-name="history" data-from>History</button>')).toBe('history');
  });

  it('is nothing when it is gone, or when the keyboard was nowhere', () => {
    expect(leaveAndReturn(node('a', '<button aria-label="Open" data-from>Open</button>'), '<p>Empty</p>')).toBeUndefined();
    expect(describeTrailFocus(null)).toBeNull();
  });

  it('is a control that can take the keyboard, also when only its card is known', () => {
    const drawn = draw(node('a', '<span>Title</span><button data-name="first">Open</button>'));
    expect(findTrailFocus({ nodeId: 'a' }, drawn)?.dataset.name).toBe('first');
  });
});
