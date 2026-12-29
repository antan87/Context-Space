import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { AppSidebar } from './AppSidebar.js';
import { floatingChatStore } from '../features/chat/floatingChatStore.js';
import { RUNNING_TERMINALS_KEY } from '../features/chat/useRunningTerminals.js';
import { needsYouKey } from '../features/overview/needsYou.js';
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
  /** What the AIs did, by workspace; null while that is not known. */
  summaries: Record<string, unknown> | null = {},
  needs?: unknown[],
) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  if (terminals) queryClient.setQueryData(RUNNING_TERMINALS_KEY, terminals);
  const active = (props.workspaces ?? mockWorkspaces).filter(entry => !entry.archivedAt).map(entry => entry.branchName);
  if (needs) queryClient.setQueryData(needsYouKey(active), { workspaces: needs });
  if (summaries) queryClient.setQueryData(['workspace-summaries', active], summaries);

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
    for (const label of ['All work', 'Conversation', 'New conversation', 'Goal', 'Plan', 'Artifacts', 'Browser', 'Review', 'Pull requests', 'Insights', 'Overview', 'Skills', 'Other work', 'Switch back', 'Connections', 'Find']) {
      expect(html).toContain(label);
    }
    expect(html).toContain('href="/workspaces/feat%2Falpha/goal"');
    expect(html).toContain('href="/workspaces/feat%2Falpha/board"');
    expect(html).toContain('href="/workspaces/feat%2Falpha/documents"');
    expect(html).toContain('href="/workspaces/feat%2Falpha/browser"');
    expect(html).toContain('href="/workspaces/feat%2Falpha/pulls"');
    expect(html).toContain('href="/workspaces/feat%2Falpha/insights"');
    expect(html).toContain('1 repo');
  });

  it('keeps archive destinations and removes actions that require a live workspace', () => {
    const html = renderSidebar({ workspaces: [{ ...mockWorkspaces[0]!, archivedAt: '2026-10-10' }] });
    for (const label of ['Record', 'Plan', 'Artifacts']) expect(html).toContain(label);
    for (const label of ['New conversation', 'Connections', 'Pull requests', 'Browser', 'Insights']) expect(html).not.toContain(label);
    expect(html).not.toContain('href="/workspaces/feat%2Falpha/goal"');
  });

  it('names its tools for a screen reader and draws only their icons', () => {
    const html = renderSidebar();
    const tools = /<div role="group" aria-label="Tools".*?<\/div>/.exec(html)![0];
    expect([...tools.matchAll(/aria-label="([^"]+)"/g)].map(match => match[1])).toEqual(
      ['Tools', 'Goal', 'Plan', 'Artifacts', 'Browser', 'Review', 'Pull requests', 'Insights', 'Overview', 'Skills', 'Connections']);
    expect(tools).not.toMatch(/>[^<]+</);
  });

  it('offers a new workspace, also from an archived one', () => {
    expect(renderSidebar()).toMatch(/<a(?=[^>]*href="\/new")[^>]*aria-label="New workspace"/);
    expect(renderSidebar({ workspaces: [{ ...mockWorkspaces[0]!, archivedAt: '2026-10-10' }] })).toMatch(/href="\/new"/);
  });

  it('folds all workspaces under Other workspaces when no AI work is recorded', () => {
    const many = Array.from({ length: 95 }, (_, index) => ({ ...mockWorkspaces[1]!, id: `ws-${index}`, branchName: `feat/${index}`, name: `Work ${index}` }));
    const html = renderSidebar({ workspaces: [mockWorkspaces[0]!, ...many] });
    expect(html).toContain('aria-label="Workspaces"');
    expect(html).toContain('Other workspaces');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('>96<');
    expect(html.match(/aria-label="Work \d+"/g)).toBeNull();
  });

  it('makes no groups while it is not known where an AI worked', () => {
    const html = renderSidebar({}, undefined, undefined, null);
    expect(html).toContain('aria-label="Feature Beta"');
    expect(html).not.toContain('Other workspaces');
    expect(html).not.toContain('No AI work');
  });

  it('shows on the folded list that something in it waits, and dates a row by its work', () => {
    const at = (days: number) => Date.now() - days * 86_400_000;
    const chat = { id: 'c', title: 'c', agent: 'Claude', status: 'ready' };
    const html = renderSidebar({}, undefined, undefined, { 'feat/alpha': { ...chat, waitingFor: 'question', lastAt: at(20) },
      'feat/beta': { ...chat, waitingFor: 'question', lastAt: at(5), cliAt: at(3) } });
    expect(html).toContain('1 waiting for you');
    expect(html).toContain('>3 d<');
    expect(html).toContain('Waiting for you, 5 days ago');
  });

  it('says in the tooltip of a row what it is asked and what goes on, and adds no words to the menu', () => {
    const chat = { id: 'c', title: 'c', agent: 'Claude', status: 'ready', waitingFor: 'reply', asks: 'May I merge **#702** into main?', lastAt: Date.now() };
    const html = renderSidebar({}, undefined, undefined, { 'feat/beta': chat }, [
      { workspaceId: 'feat/beta', now: 'Export the `report`', current: { id: 'c', title: 'Reports' }, questions: [], proposals: [], failedChecks: [], closedByAi: [] }]);
    expect(html).toContain('data-state-icon="Asks to push, merge or release"');
    expect(html).toMatch(/title="Feature Beta\nMay I merge #702 into main\?\nAsks to push, merge or release, just now\nNow: Export the report\n/);
    expect(html.replace(/<[^>]*>/g, ' ')).not.toContain('Export the');
  });

  it('holds no list in Find while it is closed, since it is on every page', () => {
    const html = renderSidebar();
    expect(html).toContain('Jump to a workspace or page');
    expect(html).not.toContain('role="option"');
  });

  it('groups a running workspace under Worked on today and ignores idle CLI starts', () => {
    const empty = renderSidebar();
    expect(empty).not.toContain('data-state-icon');
    expect(empty).not.toContain('Worked on today');
    expect(empty).toContain('Other workspaces');
    const now = new Date().toISOString();
    const idleHtml = renderSidebar({}, undefined, [{ id: 't', target: 'claude', workspace: 'feat/beta', state: 'running', attached: true, startedAt: now, lastOutputAt: now, idleStart: true } as unknown as RunningTerminal]);
    expect(idleHtml).not.toContain('Worked on today');
    expect(idleHtml).not.toContain('data-state-icon="Running"');

    const html = renderSidebar({}, undefined, [{ id: 't', target: 'claude', workspace: 'feat/beta', state: 'running', attached: true, startedAt: now, lastOutputAt: now } as unknown as RunningTerminal]);
    expect(html).toContain('Worked on today');
    expect(html).toMatch(/title="Running"[^>]*>.*?running-ring-turn.*?data-state-icon="Running".*?<span class="sr-only">Running<\/span>/);
    expect(html.match(/running-ring-turn/g)).toHaveLength(1);
    expect(html).toContain('aria-description="Running"');
  });

  it('starts folded under 1040 px with the window bar, content and a route to All work', () => {
    matchesQuery = () => false;
    const html = renderSidebar({}, '/workspaces/feat%2Falpha/goal');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('Switch back');
    expect(html).toContain('Workspace content');
    expect(html).not.toContain('aria-label="This work"');
    expect(html).toContain('href="/workspaces/feat%2Falpha/goal"');
    expect(html).toMatch(/aria-current="page"[^>]*href="\/workspaces\/feat%2Falpha\/goal"|href="\/workspaces\/feat%2Falpha\/goal"[^>]*aria-current="page"/);
    expect(html).toContain('aria-[current=page]:bg-primary/10');
  });
});
