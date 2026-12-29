import { createRoot } from 'react-dom/client';
import { expect, it } from 'vitest';
import { page } from 'vitest/browser';
import { LoadFailed } from '../components/LoadFailed.js';
import { loadWhenShown } from './loadWhenShown.js';

it('leaves the rest of the app standing when a part cannot be loaded, and offers a reload', async () => {
  const Part = loadWhenShown<object>(() => Promise.reject(new Error('gone')), { failed: <LoadFailed /> });
  const pane = document.createElement('div');
  document.body.append(pane);
  const root = createRoot(pane);
  try {
    root.render(<><p>The app</p><Part /></>);
    await expect.element(page.getByRole('alert')).toMatchTextContent(/could not be loaded/);
    await expect.element(page.getByRole('button', { name: 'Reload' })).toBeVisible();
    await expect.element(page.getByText('The app')).toBeVisible();
  } finally {
    root.unmount();
    pane.remove();
  }
});
