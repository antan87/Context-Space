import { afterEach, beforeEach, expect, it } from 'vitest';
import { useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { HashRouter, useLocation, useNavigate, type NavigateFunction } from 'react-router-dom';
import { useReplaceAddress } from './useReplaceAddress.js';

let root: Root;
let place: HTMLElement;
const now = {} as { navigate: NavigateFunction; replace: ReturnType<typeof useReplaceAddress> };

/** Shows the address, and hands the test what a screen drawn for that address holds. */
function Screen() {
  const location = useLocation();
  const navigate = useNavigate();
  const replace = useReplaceAddress();
  useEffect(() => { Object.assign(now, { navigate, replace }); }, [navigate, replace]);
  return <p>{location.pathname + location.search} {JSON.stringify(location.state)}</p>;
}
const shows = (text: string) => expect.poll(() => place.textContent).toBe(text);

beforeEach(async () => {
  window.history.replaceState(null, '', '#/board?area=one');
  place = document.body.appendChild(document.createElement('div'));
  root = createRoot(place);
  flushSync(() => root.render(<HashRouter><Screen /></HashRouter>));
  await shows('/board?area=one null');
});
afterEach(() => { root.unmount(); place.remove(); window.history.replaceState(null, '', '#/'); });

it('replaces the first address, and one the app went to, without a new step for Back', async () => {
  const steps = window.history.length;
  now.replace('/board', { from: 'first' });
  await shows('/board {"from":"first"}');
  expect(window.history.length).toBe(steps);

  void now.navigate('/board?area=two');
  await shows('/board?area=two null');
  now.replace('/board');
  await shows('/board null');
  expect(window.location.hash).toBe('#/board');
});

it('does nothing once the browser is at another address, also when that one reads the same', async () => {
  const left = now.replace;
  void now.navigate('/settings');
  // At once: the address is new, and the screen for it is not drawn yet.
  left('/board');
  await shows('/settings null');
  expect(window.location.hash).toBe('#/settings');

  const leftAgain = now.replace;
  void now.navigate('/settings', { state: { again: true } });
  leftAgain('/board');
  await shows('/settings {"again":true}');
  expect(window.location.hash).toBe('#/settings');
});
