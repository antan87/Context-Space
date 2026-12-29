import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { useAccountUsage } from './accountUsage.js';

function Place({ name }: { name: string }) {
  const { failed, check } = useAccountUsage();
  return <button type="button" onClick={check}>{name}: {failed ? 'failed' : 'fine'}</button>;
}

it('tells every place that shows the limits whether the last check failed', async () => {
  let broken = true;
  vi.stubGlobal('fetch', async (url: string) => {
    const { pathname } = new URL(url, location.origin);
    if (pathname === '/api/terminals/bootstrap') return Response.json({ token: 't', expiresAt: Date.now() + 60_000 });
    return broken && pathname === '/api/usage/check' ? new Response('{}', { status: 500 }) : Response.json([]);
  });
  const pane = document.createElement('div');
  document.body.append(pane);
  const root = createRoot(pane);
  try {
    root.render(<QueryClientProvider client={new QueryClient()}><Place name="Menu" /><Place name="Page" /></QueryClientProvider>);
    await page.getByRole('button', { name: 'Menu: fine' }).click();
    await expect.element(page.getByText('Menu: failed')).toBeVisible();
    await expect.element(page.getByText('Page: failed')).toBeVisible();
    broken = false;
    await page.getByText('Page: failed').click();
    await expect.element(page.getByText('Page: fine')).toBeVisible();
    await expect.element(page.getByText('Menu: fine')).toBeVisible();
  } finally {
    root.unmount();
    pane.remove();
    vi.unstubAllGlobals();
  }
});
