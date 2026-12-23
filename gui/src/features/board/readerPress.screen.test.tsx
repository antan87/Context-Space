import { afterEach, describe, expect, it } from 'vitest';
import { startTrail } from './boardReaderTrail.js';
import type { OpenReader } from './boardState.js';
import { pressMeans } from './readerPress.js';

const picture = { path: 'shots/after.png', title: 'After', card: 'card:after' };
const reader: OpenReader = { target: picture, request: 1, trail: startTrail(picture) };
const beside = { reader, areaOpen: true, covers: false, layout: 'side' as const, card: 'card:after', opener: null };

let pane: HTMLElement | undefined;
/** Draws `html` and says what a press on the element with `data-press` means. */
function press(html: string, where: Partial<typeof beside> | { covers: true } | { layout: 'large' } = {}) {
  pane?.remove();
  pane = document.createElement('div');
  pane.innerHTML = html;
  document.body.append(pane);
  return pressMeans(pane.querySelector('[data-press]'), { ...beside, ...where });
}
afterEach(() => { pane?.remove(); pane = undefined; });

const inArea = (html: string) => `<section id="board-area">${html}</section>`;
const node = (id: string, type = 'file') => inArea(`<div class="react-flow__node react-flow__node-${type}" data-id="${id}"><button data-press>Open</button></div>`);

describe('a press while the reader is open beside an Area', () => {
  it('leaves the reader open on the reader itself, on the pane\'s own buttons, and on another card', () => {
    expect(press('<aside data-board-reader><p data-press>Text</p></aside>')).toBe('no');
    expect(press('<div data-pane-actions><button data-press>Show chat</button></div>')).toBe('no');
    expect(press(node('card:before'))).toBe('no');
  });

  it('closes it on empty space, outside the Area, and on the controls of a row', () => {
    expect(press(inArea('<div data-press></div>'))).toBe('close');
    expect(press('<nav><button data-press>Files</button></nav>')).toBe('close');
    for (const type of ['fold', 'more', 'pager', 'step']) expect(press(node('row:step:a', type)), type).toBe('close');
  });

  it('knows its own card, and closes on any other card once it covers them', () => {
    expect(press(node('card:after'))).toBe('same');
    expect(press(node('card:before'), { covers: true })).toBe('close');
    expect(press(node('card:before'), { layout: 'large' })).toBe('close');
  });

  it('does not take another picture of the story\'s step for its own card', () => {
    const story = inArea('<div data-board-node data-id="card:after"><span data-story-variant><button data-press>Phone</button></span></div>');
    expect(press(story)).toBe('no');
  });
});

describe('a press while the reader is open beside the overview', () => {
  const onOverview = (html: string) => press(`<div id="board-overview">${html}</div>`, { areaOpen: false });

  it('knows the picture it shows by its card, else by its path', () => {
    expect(onOverview('<button data-press data-card="card:after" data-path="shots/after.png"></button>')).toBe('same');
    expect(onOverview('<button data-press data-card="card:other" data-path="shots/after.png"></button>')).toBe('no');
    expect(onOverview('<button data-press data-path="shots/after.png"></button>')).toBe('same');
  });

  it('stays open for another picture, and closes for everything else', () => {
    expect(onOverview('<button data-press data-path="shots/before.png"></button>')).toBe('no');
    expect(onOverview('<button data-press>Reports export to CSV</button>')).toBe('close');
    expect(onOverview('<div data-press></div>')).toBe('close');
  });
});
