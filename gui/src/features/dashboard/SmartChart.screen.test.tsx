import { afterEach, beforeEach, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import { createRoot, type Root } from 'react-dom/client';
import { flushSync } from 'react-dom';
import '../../index.css';
import { Ranking } from './SmartChart.js';

let root: Root;
let place: HTMLElement;
beforeEach(() => {
  place = document.body.appendChild(document.createElement('div'));
  root = createRoot(place);
});
afterEach(() => { root.unmount(); place.remove(); });

const show = (rows: { name: string; errors: number | null }[]) => flushSync(() => root.render(
  <div style={{ display: 'flex', height: 300, width: 400 }}><Ranking draw={{ kind: 'bars', label: 'name', value: 'errors' }} rows={rows} /></div>,
));

it('says that a ranking has no values, and shows every row that fits when they come', async () => {
  show([{ name: 'First', errors: null }]);
  await expect.element(page.getByRole('alert')).toBeVisible();
  show([{ name: 'First', errors: 3 }, { name: 'Second', errors: 2 }, { name: 'Third', errors: 1 }]);
  await expect.element(page.getByTitle('Third')).toBeVisible();
});
