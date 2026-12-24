import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { createRoot, type Root } from 'react-dom/client';
import { useSyncWorkspace } from './useSyncWorkspace.js';

let root: Root | undefined;
let pane: HTMLElement | undefined;
const showToast = vi.fn();
afterEach(() => { root?.unmount(); pane?.remove(); root = undefined; vi.unstubAllGlobals(); showToast.mockClear(); });

function Panel({ workspace }: { workspace: string }) {
  const { syncResults, sync, dismissSync } = useSyncWorkspace(workspace, showToast);
  return <>
    <button onClick={() => void sync()}>Sync {workspace}</button>
    <button onClick={dismissSync}>Dismiss {workspace}</button>
    <output aria-label={workspace}>{syncResults?.map((result) => result.repoName).join() ?? 'nothing'}</output>
  </>;
}
function show(...workspaces: string[]) {
  root?.unmount();
  pane ??= document.createElement('div');
  document.body.append(pane);
  root = createRoot(pane);
  root.render(<QueryClientProvider client={new QueryClient()}>{workspaces.map((name) => <Panel key={name} workspace={name} />)}</QueryClientProvider>);
}

it('shows the outcome in its own workspace only, and again when Review is opened later', async () => {
  vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ results: [{ repoName: 'app', success: true, message: 'up to date' }] }), { headers: { 'content-type': 'application/json' } }));
  show('one', 'two');
  await page.getByRole('button', { name: 'Sync one' }).click();
  await expect.element(page.getByLabelText('one', { exact: true })).toMatchTextContent('app');
  await expect.element(page.getByLabelText('two', { exact: true })).toMatchTextContent('nothing');
  show('one');
  await expect.element(page.getByLabelText('one', { exact: true })).toMatchTextContent('app');
  await page.getByRole('button', { name: 'Dismiss one' }).click();
  await expect.element(page.getByLabelText('one', { exact: true })).toMatchTextContent('nothing');
});

it('says so when the server refuses', async () => {
  vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ error: 'Another sync is running.' }), { status: 409, headers: { 'content-type': 'application/json' } }));
  show('three');
  await page.getByRole('button', { name: 'Sync three' }).click();
  await vi.waitFor(() => expect(showToast).toHaveBeenCalledWith('Could not sync: Another sync is running.', 'error'));
  await expect.element(page.getByLabelText('three', { exact: true })).toMatchTextContent('nothing');
});
