import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { AppSidebar } from './AppSidebar.js';
import { floatingChatStore } from '../features/chat/floatingChatStore.js';
import { RUNNING_TERMINALS_KEY } from '../features/chat/useRunningTerminals.js';
import type { RunningTerminal } from '../features/terminal/client.js';
import type { Feature } from '../types.js';

const originalDocument = globalThis.document;
const originalWindow = globalThis.window;

const storage = new Map<string, string>();
// A wide desktop unless a test sets another viewport.
const wideDesktop = (query: string) => query.includes('min-width: 1040px');
let matchesQuery = wideDesktop;
const DOCKED_KEY = 'ctxspace_sidebar_docked_v1';

const localStorageMock = {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => storage.set(key, value),
  removeItem: (key: string) => storage.delete(key),
  clear: () => storage.clear(),
};

beforeAll(() => {
  (globalThis as unknown as { localStorage: unknown }).localStorage = localStorageMock;
  (globalThis as unknown as { document: unknown }).document = {
    visibilityState: 'visible',
    hasFocus: () => true,
    addEventListener: () => {},
    removeEventListener: () => {},
    documentElement: { classList: { add: () => {}, remove: () => {}, toggle: () => {} }, dataset: {} },
    querySelector: () => null,
  };
  (globalThis as unknown as { window: unknown }).window = {
    innerWidth: 1440,
    addEventListener: () => {},
    removeEventListener: () => {},
    matchMedia: (query: string) => ({
      matches: matchesQuery(query),
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
  };
});

afterAll(() => {
  (globalThis as unknown as { document: unknown }).document = originalDocument;
  (globalThis as unknown as { window: unknown }).window = originalWindow;
});

beforeEach(() => {
  storage.clear();
  matchesQuery = wideDesktop;
  // Most of these are about the full list, which is only on screen once it is docked.
  storage.set(DOCKED_KEY, 'true');
  floatingChatStore.removeTab('feat/alpha');
  floatingChatStore.removeTab('feat/beta');
});

const mockWorkspaces: Feature[] = [
  {
    id: 'ws-alpha',
    branchName: 'feat/alpha',
    name: 'Feature Alpha',
    description: 'First test feature',
    workspacePath: '/path/to/alpha',
    createdAt: '2026-10-01T12:00:00Z',
    repos: ['repo-a'],
  },
  {
    id: 'ws-beta',
    branchName: 'feat/beta',
    name: 'Feature Beta',
    description: 'Second test feature',
    workspacePath: '/path/to/beta',
    createdAt: '2026-10-02T12:00:00Z',
    repos: ['repo-b'],
  },
];

function renderSidebar(
  props: Partial<Parameters<typeof AppSidebar>[0]> = {},
  initialPath = '/workspaces/feat%2Falpha',
  terminals?: RunningTerminal[],
) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  if (terminals) queryClient.setQueryData(RUNNING_TERMINALS_KEY, terminals);

  return renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(
        MemoryRouter,
        { initialEntries: [initialPath] },
        createElement(AppSidebar, {
          appVersion: '2.39.0',
          workspaces: mockWorkspaces,
          children: createElement("main", null, "Workspace content"),
          ...props,
        })
      )
    )
  );
}

describe('workspace menu', () => {
  it('shows the workspace, its live destinations, and its repository count', () => {
    const html = renderSidebar();
    for (const label of ['All work', 'Conversation', 'New conversation', 'Plan', 'Artifacts', 'Review', 'Pull requests', 'Overview', 'Skills', 'Other work', 'Switch back', 'Connections', 'Find']) {
      expect(html).toContain(label);
    }
    expect(html).toContain('href="/workspaces/feat%2Falpha/board"');
    expect(html).toContain('href="/workspaces/feat%2Falpha/documents"');
    expect(html).toContain('href="/workspaces/feat%2Falpha/pulls"');
    expect(html).toContain('1 repo');
  });

  it('keeps archive destinations and removes actions that require a live workspace', () => {
    const html = renderSidebar({ workspaces: [{ ...mockWorkspaces[0]!, archivedAt: '2026-10-10' }] });
    for (const label of ['Record', 'Plan', 'Artifacts']) expect(html).toContain(label);
    for (const label of ['New conversation', 'Connections', 'Pull requests']) expect(html).not.toContain(label);
  });

  it('starts folded under 1040 px with the window bar, content and a route to All work', () => {
    matchesQuery = () => false;
    const html = renderSidebar();
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('Switch back');
    expect(html).toContain('Workspace content');
    expect(html).not.toContain('aria-label="This work"');
  });
});
