import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';

import '../../index.css';
import type { PhoneAccessShown } from '../../../../src/shared/phone-access.js';
import { PhonesPanel } from './PhonesPanel.js';

const closed = { step: 'closed' } as const;
const pixel = { id: 'p1', name: 'Pixel', workspaces: ['shop'], approves: false, addedAt: new Date().toISOString(), connected: true };
const soon = () => Date.now() + 120_000;

let cleanUp: () => void = () => undefined;
afterEach(() => { cleanUp(); vi.unstubAllGlobals(); });

/** The panel against a small stand-in for the server. `answer` gives the state after a change, or an error to show. */
function show(start: PhoneAccessShown, answer: (call: string) => PhoneAccessShown | string = () => start) {
  const server = { now: start, calls: [] as string[] };
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const { pathname } = new URL(url, location.origin);
    if (pathname === '/api/terminals/bootstrap') return Response.json({ token: 't', expiresAt: Date.now() + 60_000 });
    if (init.method !== 'GET') {
      const call = `${init.method} ${pathname}${init.body ? ` ${String(init.body)}` : ''}`;
      server.calls.push(call);
      const next = answer(call);
      if (typeof next === 'string') return Response.json({ error: next }, { status: 409 });
      server.now = next;
    }
    return Response.json(server.now);
  });
  const pane = document.createElement('div');
  document.body.append(pane);
  const root = createRoot(pane);
  root.render(
    <QueryClientProvider client={new QueryClient()}>
      <PhonesPanel workspaces={[{ id: 'shop', branchName: 'Web shop' }, { id: 'docs', branchName: 'Handbook' }]} />
    </QueryClientProvider>,
  );
  cleanUp = () => { root.unmount(); pane.remove(); };
  return server;
}

const button = (name: string) => page.getByRole('button', { name, exact: true });

it('turns phones on, and offers to add one only then', async () => {
  const server = show({ on: false, phones: [], pairing: closed }, () => ({ on: true, phones: [], pairing: closed }));
  const turn = page.getByRole('switch', { name: 'Let phones connect' });
  await expect.element(turn).not.toBeChecked();
  expect(button('Add a phone').query()).toBeNull();
  await turn.click();
  await expect.element(button('Add a phone')).toBeVisible();
  await expect.element(turn).toBeChecked();
  expect(server.calls).toEqual(['POST /api/phones {"on":true}']);
});

it('shows a code for the chosen workspaces, then asks about the phone that used it', async () => {
  const on = { on: true, phones: [], pairing: closed };
  const server = show(on, (call) => (call.includes('accept')
    ? { on: true, phones: [pixel], pairing: closed }
    : { ...on, pairing: { step: 'code', code: 'contextspace://pair?v=1&k=a&s=b&a=c', expiresAt: soon() } }));
  await button('Add a phone').click();
  await expect.element(button('Show code')).toBeDisabled();
  await page.getByRole('checkbox', { name: 'Web shop' }).click();
  await button('Show code').click();
  await expect.element(page.getByRole('img', { name: 'Code for your phone' })).toBeVisible();

  server.now = { ...on, pairing: { step: 'asking', phone: { name: 'Pixel', checkNumber: '012345' }, expiresAt: soon() } };
  await expect.element(page.getByText('012 345'), { timeout: 3_000 }).toBeVisible();
  expect(page.getByRole('img', { name: 'Code for your phone' }).query()).toBeNull();
  await button('Allow this phone').click();
  await expect.element(page.getByText('Connected now · Web shop')).toBeVisible();
  expect(page.getByText('No phone was added').query()).toBeNull();
  expect(server.calls).toEqual(['POST /api/phones/pairing {"workspaces":["shop"],"approves":true}', 'POST /api/phones/pairing/accept {"checkNumber":"012345"}']);
});

it('says so when the code ran out', async () => {
  const on = { on: true, phones: [], pairing: closed };
  const server = show(on, () => ({ ...on, pairing: { step: 'code', code: 'contextspace://pair?v=1', expiresAt: soon() } }));
  await button('Add a phone').click();
  await page.getByRole('checkbox', { name: 'Handbook' }).click();
  await button('Show code').click();
  await expect.element(page.getByRole('img', { name: 'Code for your phone' })).toBeVisible();
  server.now = on;
  await expect.element(page.getByText('No phone was added.'), { timeout: 3_000 }).toBeVisible();
  await expect.element(button('Add a phone')).toBeVisible();
});

it('says no to a phone without adding it', async () => {
  const on = { on: true, phones: [], pairing: closed };
  const server = show({ ...on, pairing: { step: 'asking', phone: { name: 'Someone', checkNumber: '999111' }, expiresAt: soon() } }, () => on);
  await button('Don’t allow').click();
  await expect.element(button('Add a phone')).toBeVisible();
  expect(server.calls).toEqual(['DELETE /api/phones/pairing']);
});

it('changes the workspaces of a phone, and removes it only after a second yes', async () => {
  const on: PhoneAccessShown = { on: true, phones: [{ ...pixel, workspaces: ['shop', 'deleted'] }], pairing: closed };
  const server = show(on, (call) => (call.startsWith('PUT') ? { ...on, phones: [{ ...pixel, workspaces: ['shop', 'docs'] }] } : { ...on, phones: [] }));
  await button('Change workspaces of Pixel').click();
  await page.getByRole('checkbox', { name: 'Handbook' }).click();
  await button('Save workspaces').click();
  await expect.element(page.getByText('Connected now · Web shop, Handbook')).toBeVisible();

  await button('Remove Pixel').click();
  await button('Cancel').click();
  expect(server.calls).toEqual(['PUT /api/phones/p1 {"workspaces":["shop","docs"]}']);
  await button('Remove Pixel').click();
  await button('Remove phone').click();
  await expect.element(page.getByText('Pixel', { exact: true })).not.toBeInTheDocument();
  expect(server.calls.at(-1)).toBe('DELETE /api/phones/p1');
});

it('gives a phone every workspace, also new ones, when that is chosen', async () => {
  const on: PhoneAccessShown = { on: true, phones: [pixel], pairing: closed };
  const server = show(on, (call) => ({ ...on, phones: [{ ...pixel, workspaces: call.includes('"all"') ? 'all' : ['docs'] }] }));
  const all = page.getByRole('checkbox', { name: 'All workspaces' });
  await button('Change workspaces of Pixel').click();
  await expect.element(all).not.toBeChecked();
  await all.click();
  expect(page.getByRole('checkbox', { name: 'Web shop' }).query()).toBeNull();
  await button('Save workspaces').click();
  await expect.element(page.getByText('Connected now · All workspaces')).toBeVisible();

  await button('Change workspaces of Pixel').click();
  await expect.element(all).toBeChecked();
  await all.click();
  await expect.element(button('Save workspaces')).toBeDisabled();
  await page.getByRole('checkbox', { name: 'Handbook' }).click();
  await button('Save workspaces').click();
  await expect.element(page.getByText('Connected now · Handbook')).toBeVisible();
  expect(server.calls).toEqual(['PUT /api/phones/p1 {"workspaces":"all"}', 'PUT /api/phones/p1 {"workspaces":["docs"]}']);
});

it('lets a phone approve commands only when that is on', async () => {
  const on: PhoneAccessShown = { on: true, phones: [pixel], pairing: closed };
  const server = show(on, (call) => ({ ...on, phones: [{ ...pixel, approves: call.includes('true') }] }));
  const approve = page.getByRole('switch', { name: 'Approve commands from Pixel' });
  await expect.element(approve).not.toBeChecked();
  await approve.click();
  await expect.element(approve).toBeChecked();
  await approve.click();
  await expect.element(approve).not.toBeChecked();
  expect(server.calls).toEqual(['PUT /api/phones/p1 {"approves":true}', 'PUT /api/phones/p1 {"approves":false}']);
  await button('Add a phone').click();
  await page.getByRole('checkbox', { name: /^All workspaces/ }).click();
  await page.getByRole('checkbox', { name: /^Approve commands/ }).click();
  await button('Show code').click();
  await vi.waitFor(() => expect(server.calls.at(-1)).toBe('POST /api/phones/pairing {"workspaces":"all","approves":false}'));
});

it('keeps a phone in sight whose removal was not saved, and tries again', async () => {
  const on = { on: true, phones: [], pairing: closed };
  const server = show({ ...on, phones: [{ ...pixel, connected: false, removalNotSaved: true }] }, () => on);
  await expect.element(page.getByText('Disconnected, but not removed yet.')).toBeVisible();
  expect(button('Change workspaces of Pixel').query()).toBeNull();
  await button('Remove Pixel again').click();
  await expect.element(page.getByText('Pixel', { exact: true })).not.toBeInTheDocument();
  expect(server.calls).toEqual(['DELETE /api/phones/p1']);
});

it('offers away from home only where there is a server for it, and says whether it is reached', async () => {
  const on = { on: true, phones: [], pairing: closed };
  const server = show({ ...on, away: { on: false, connected: false } }, () => ({ ...on, away: { on: true, connected: true } }));
  const away = page.getByRole('switch', { name: 'Away from home' });
  await expect.element(away).not.toBeChecked();
  await away.click();
  await expect.element(page.getByText('Ready')).toBeVisible();
  await expect.element(away).toBeChecked();
  expect(server.calls).toEqual(['POST /api/phones/away {"on":true}']);
  cleanUp();

  show(on);
  await expect.element(button('Add a phone')).toBeVisible();
  expect(page.getByRole('switch', { name: 'Away from home' }).query()).toBeNull();
});

it('shows what is wrong, and what the server refused', async () => {
  const server = show({ on: true, problem: 'Phones cannot connect: another program uses port 28470.', phones: [pixel], pairing: closed }, () => 'The list could not be saved.');
  await expect.element(page.getByText('another program uses port 28470')).toBeVisible();
  expect(button('Add a phone').query()).toBeNull();
  await button('Remove Pixel').click();
  await button('Remove phone').click();
  await expect.element(page.getByText('The list could not be saved.')).toBeVisible();
  expect(server.calls).toHaveLength(1);
});
