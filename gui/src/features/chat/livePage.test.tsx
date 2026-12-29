import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import { LivePage, lockedFrame } from './LivePage.js';

describe('LivePage', () => {
  it('re-exports lockedFrame restricting frame-src to the scoped /view/ folder', () => {
    const html = lockedFrame('http://localhost:3100/view/tok123/design/mock.html?frame=1');
    expect(html).toContain('frame-src http://localhost:3100/view/tok123/');
    expect(html).toContain('sandbox="allow-scripts"');
  });

  it('renders an inline Interact toggle and open action without nesting interactive buttons', () => {
    const html = renderToStaticMarkup(
      createElement(
        QueryClientProvider,
        { client: new QueryClient() },
        createElement(LivePage, {
          workspaceId: 'ws-1',
          file: { path: 'design/mock.html', name: 'mock.html', kind: 'page', entry: 1, live: true },
          onOpen: () => {},
          onRefused: () => {},
        }),
      ),
    );
    expect(html).toContain('data-live-page=""');
    expect(html).toContain('aria-label="Interact with mock.html inline"');
    expect(html).toContain('aria-label="Open mock.html"');
    expect(html).toContain('aria-label="Open mock.html beside chat"');
    expect(html).toContain('Interact');
  });
});
