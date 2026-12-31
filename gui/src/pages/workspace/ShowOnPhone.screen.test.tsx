import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';

import '../../index.css';
import type { PhoneAccessShown, PhoneShown } from '../../../../src/shared/phone-access.js';
import { ShowOnPhone } from './ShowOnPhone.js';

const phone = (name: string, workspaces: PhoneShown['workspaces']): PhoneShown => ({ id: name.toLowerCase(), name, workspaces, approves: false, addedAt: new Date().toISOString(), connected: false });
const state = (...phones: PhoneShown[]): PhoneAccessShown => ({ on: true, phones, pairing: { step: 'closed' } });

let cleanUp: () => void = () => undefined;
afterEach(() => { cleanUp(); vi.unstubAllGlobals(); });

function show(start: PhoneAccessShown | null, after: PhoneAccessShown | string = state()) {
  const seen = { calls: [] as string[], reads: 0, toast: vi.fn() };
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const { pathname } = new URL(url, location.origin);
    if (pathname === '/api/terminals/bootstrap') return Response.json({ token: 't', expiresAt: Date.now() + 60_000 });
    if (init.method === 'GET') { seen.reads += 1; return start ? Response.json(start) : new Response('Not found', { status: 404 }); }
    seen.calls.push(`${init.method} ${pathname} ${String(init.body)}`);
    return typeof after === 'string' ? Response.json({ error: after }, { status: 409 }) : Response.json(after);
  });
  const pane = document.createElement('div');
  document.body.append(pane);
  const root = createRoot(pane);
  root.render(<QueryClientProvider client={new QueryClient()}><ShowOnPhone workspaceId="docs" showToast={seen.toast} /></QueryClientProvider>);
  cleanUp = () => { root.unmount(); pane.remove(); };
  return seen;
}
const button = page.getByRole('button', { name: 'Show on phone' });

it('lets the phone use this workspace with one click, shows a tick, and then goes away', async () => {
  const seen = show(state(phone('Pixel', ['shop'])), state(phone('Pixel', ['shop', 'docs'])));
  await button.click();
  await expect.element(button).not.toBeInTheDocument();
  expect(seen.calls).toEqual(['POST /api/phones/pixel/workspaces {"workspace":"docs"}']);
  await expect.element(page.getByRole('status')).toHaveTextContent('On Pixel');
  await expect.element(page.getByRole('status'), { timeout: 3_000 }).not.toBeInTheDocument();
  expect(seen.toast).not.toHaveBeenCalled();
});

it('asks which one when several phones cannot see it', async () => {
  const seen = show(state(phone('Pixel', ['shop']), phone('Tablet', []), phone('Work', 'all')));
  await button.click();
  await expect.element(page.getByRole('menuitem', { name: 'Pixel' })).toBeVisible();
  expect(page.getByRole('menuitem', { name: 'Work' }).query()).toBeNull();
  await page.getByRole('menuitem', { name: 'Tablet' }).click();
  await expect.poll(() => seen.calls).toEqual(['POST /api/phones/tablet/workspaces {"workspace":"docs"}']);
});

it.each([
  ['the phone already may', state(phone('Pixel', ['docs']))],
  ['the phone may use all of them', state(phone('Pixel', 'all'))],
  ['there is no phone', state()],
  ['phones are turned off', { ...state(phone('Pixel', ['shop'])), on: false }],
  ['this window may not manage phones', null],
])('is not there when %s', async (_why, now) => {
  const seen = show(now);
  await expect.poll(() => seen.reads).toBe(1);
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(button.query()).toBeNull();
});

it('says what went wrong and stays', async () => {
  const seen = show(state(phone('Pixel', ['shop'])), 'This phone is no longer connected.');
  await button.click();
  await expect.poll(() => seen.toast.mock.calls).toEqual([['This phone is no longer connected.', 'error']]);
  await expect.element(button).toBeVisible();
});
