import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Component, Suspense, startTransition, type ComponentType, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { loadWhenShown } from './loadWhenShown.js';

let root: Root;
let place: HTMLElement;
beforeEach(() => {
  place = document.body.appendChild(document.createElement('div'));
  root = createRoot(place);
});
afterEach(() => { root.unmount(); place.remove(); });

type Named = ComponentType<{ name: string }>;
const Board: Named = ({ name }) => <p>Board of {name}</p>;

/** Code that arrives when the test says so. */
function code() {
  let arrive!: (part: Named) => void; let fail!: (error: Error) => void;
  const load = vi.fn(() => new Promise<Named>((resolve, reject) => { arrive = resolve; fail = reject; }));
  return { load, arrive: (part: Named) => arrive(part), fail: (error: Error) => fail(error) };
}
/** Long enough for React to draw what is ready, and far less than the 300 ms it holds back what follows a Suspense placeholder. */
const aMoment = () => new Promise((resolve) => setTimeout(resolve, 20));

it('shows the loading notice, then the part as soon as its code has arrived', async () => {
  const board = code();
  const Late = loadWhenShown(board.load, { loading: <p>Loading the board</p> });
  flushSync(() => root.render(<Late name="demo" />));
  expect(place.textContent).toBe('Loading the board');

  board.arrive(Board);
  await aMoment();

  expect(place.textContent).toBe('Board of demo');
});

it('loads the code once, and shows a part that is already there without a notice', async () => {
  const board = code();
  const Late = loadWhenShown(board.load, { loading: <p>Loading the board</p> });
  flushSync(() => root.render(<><Late name="one" /><Late name="two" /></>));
  board.arrive(Board);
  await aMoment();
  expect(place.textContent).toBe('Board of oneBoard of two');

  flushSync(() => root.render(<Late key="again" name="three" />));

  expect(place.textContent).toBe('Board of three');
  expect(board.load).toHaveBeenCalledTimes(1);
});

it('hands a failure to the error boundary around it', async () => {
  class Boundary extends Component<{ children: ReactNode }, { message?: string }> {
    state: { message?: string } = {};
    static getDerivedStateFromError(error: Error) { return { message: error.message }; }
    render() { return this.state.message ?? this.props.children; }
  }
  const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
  const board = code();
  const Late = loadWhenShown(board.load);
  flushSync(() => root.render(<Boundary><Late name="demo" /></Boundary>));

  board.fail(new Error('The code did not arrive'));
  await aMoment();

  expect(place.textContent).toBe('The code did not arrive');
  quiet.mockRestore();
});

it('keeps the page you leave on screen until the next one has arrived', async () => {
  const settings = code();
  const Settings = loadWhenShown(settings.load, { loading: <p>Loading</p>, keepScreen: () => true });
  const show = (page: ReactNode) => root.render(<Suspense fallback={<p>Loading</p>}>{page}</Suspense>);
  flushSync(() => show(<p>The page before</p>));

  startTransition(() => show(<Settings name="demo" />));
  await aMoment();
  expect(place.textContent).toBe('The page before');

  settings.arrive(({ name }) => <input defaultValue={`Settings of ${name}`} />);
  await aMoment();
  const field = place.querySelector('input')!;
  expect(field.value).toBe('Settings of demo');

  // Drawn again, it is still the same field, with what was typed in it.
  field.value = 'Typed';
  flushSync(() => show(<Settings name="other" />));
  expect(place.querySelector('input')).toBe(field);
  expect(field.value).toBe('Typed');
});
