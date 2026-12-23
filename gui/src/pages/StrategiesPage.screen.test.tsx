import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { createRoot, type Root } from 'react-dom/client';
import { StrategiesPage } from './StrategiesPage.js';

const strategies = [
  { id: 'pairs', name: 'Pairs', description: 'Two at a time', content: 'Work in pairs.', custom: true },
  { id: 'relay', name: 'Relay', description: 'One after another', content: 'Hand it on.', custom: false },
];
const tools = ['codex', 'claude'].map((name) => ({ name, displayName: name === 'codex' ? 'Codex' : 'Claude Code', detected: true, command: name }));

let root: Root | undefined;
let pane: HTMLElement | undefined;
function leave() { root?.unmount(); pane?.remove(); root = undefined; pane = undefined; }
function visit(showToast = vi.fn()) {
  pane = document.createElement('div');
  document.body.append(pane);
  root = createRoot(pane);
  root.render(<QueryClientProvider client={new QueryClient()}><StrategiesPage showToast={showToast} /></QueryClientProvider>);
  return showToast;
}
/** Answers the page's requests and keeps what it sent. */
function serve() {
  const sent: { path: string; body: Record<string, unknown> }[] = [];
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    const { pathname: path } = new URL(url, location.origin);
    if (init?.method === 'POST') sent.push({ path, body: JSON.parse(String(init.body)) });
    const answer = path === '/api/ai-detect' ? tools
      : path.endsWith('/analyze') ? { analysis: 'Clear enough.' }
        : init?.method === 'POST' ? { template: { id: 'mine' } } : { templates: strategies };
    return new Response(JSON.stringify(answer), { headers: { 'content-type': 'application/json' } });
  });
  return sent;
}
afterEach(() => { leave(); vi.unstubAllGlobals(); });

it('keeps an unsaved strategy when the page is left, and saves what is on screen', async () => {
  const sent = serve();
  visit();
  await page.getByText('Pairs', { exact: true }).click();
  await page.getByRole('button', { name: 'Edit' }).click();
  await page.getByRole('textbox').last().fill('Work in pairs, and swap at noon.');
  leave();
  const showToast = visit();
  await expect.element(page.getByRole('textbox').last()).toHaveValue('Work in pairs, and swap at noon.');
  await page.getByRole('button', { name: 'Save Strategy' }).click();
  await vi.waitFor(() => expect(showToast).toHaveBeenCalledWith('Strategy template saved successfully!', 'success'));
  expect(sent).toEqual([{ path: '/api/workflows/templates', body: { id: 'pairs', name: 'Pairs', content: 'Work in pairs, and swap at noon.' } }]);
});

it('asks the first tool on this computer for a review until another is chosen', async () => {
  const sent = serve();
  visit();
  await page.getByText('Relay', { exact: true }).click();
  await page.getByRole('button', { name: /Analy[sz]e|Review|Inspect/ }).click();
  await expect.element(page.getByText('Clear enough.')).toBeVisible();
  expect(sent[0]).toMatchObject({ path: '/api/workflows/templates/relay/analyze', body: { content: 'Hand it on.', assistant: 'codex' } });
});
