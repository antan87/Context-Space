import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import '../../index.css';
import { WaitingTests } from './WaitingTests.js';

const run = (id: number, repo: string) => ({ id: `123e4567-e89b-42d3-a456-42661417400${id}`, repos: [repo], since: new Date().toISOString() });
const holder = { workspace: 'board', since: new Date(Date.now() - 185_000).toISOString() };
let waiting: ReturnType<typeof run>[];
let root: Root;
const asked = vi.fn();
let answers = true;
const client = new QueryClient();
const show = (watching: boolean) => root.render(<QueryClientProvider client={client}><WaitingTests workspaceId="mine" watching={watching} /></QueryClientProvider>);

beforeEach(() => {
  answers = true;
  client.clear();
  waiting = [run(1, 'api'), run(2, 'web')];
  vi.stubGlobal('fetch', async (url: string | URL | Request, init?: RequestInit) => {
    if (init?.method === 'POST') { asked(String(url)); waiting = waiting.filter(({ id }) => !String(url).includes(id)); return Response.json({ requested: true }); }
    if (!answers) return new Promise<Response>(() => {});
    return Response.json({ waiting, holder: waiting.length ? holder : null });
  });
  document.body.innerHTML = '<div id="row" style="width:560px;padding:12px"></div>';
  root = createRoot(document.querySelector('#row')!);
  show(true);
});
afterEach(() => { root.unmount(); vi.unstubAllGlobals(); asked.mockClear(); });

it('says whose tests run, and "Run now" starts only the run it belongs to', async () => {
  await expect.element(page.getByText('board is running its tests, 3 min so far.')).toBeVisible();
  await page.getByRole('button', { name: 'Run now: web' }).click();
  await expect.element(page.getByRole('button', { name: 'Run now: web' })).not.toBeInTheDocument();
  await expect.element(page.getByRole('button', { name: 'Run now: api' })).toBeVisible();
  expect(asked).toHaveBeenCalledTimes(1);
  expect(asked).toHaveBeenCalledWith(expect.stringContaining(`/api/workspace/mine/test-turn/${run(2, 'web').id}/run-now`));
});

it('does not show what waited during an earlier answer', async () => {
  const button = page.getByRole('button', { name: 'Run now: web' });
  await expect.element(button).toBeVisible();
  show(false);
  await expect.element(button).not.toBeInTheDocument();
  answers = false;
  show(true);
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(button.query()).toBeNull();
});
