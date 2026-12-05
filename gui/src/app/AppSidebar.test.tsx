import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { AppSidebar } from './AppSidebar.js';
import { RepositoriesToggle } from './WorkspaceRepositories.js';
import { floatingChatStore } from '../features/chat/floatingChatStore.js';
import { resolveWorkspaceShortcut } from '../features/workspace-shell/sessionShortcuts.js';
import { RUNNING_TERMINALS_KEY } from '../features/chat/useRunningTerminals.js';
import type { RunningTerminal } from '../features/terminal/client.js';
import type { Feature } from '../types.js';

const originalDocument = globalThis.document;
const originalWindow = globalThis.window;

const storage = new Map<string, string>();
// A wide desktop unless a test sets another viewport.
const wideDesktop = (query: string) => query.includes('min-width: 1000px');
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
          activeWsId: 'feat/alpha',
          ...props,
        })
      )
    )
  );
}

describe('AppSidebar - workspace status', () => {
  it.each([
    { targets: ['shell'], summary: 'no AI running' },
    { targets: ['codex', 'claude', 'shell'], summary: '1 AI working' },
    { targets: ['codex', 'claude', 'shell', 'claude'], summary: '2 AI working' },
  ])('summarizes the workspaces with an AI running as $summary', ({ targets, summary }) => {
    const terminals: RunningTerminal[] = targets.map((target, index) => ({
      id: String(index), workspace: index < 3 ? 'ws-alpha' : 'feat/beta', target, label: target,
      cwd: '/path/to/workspace', state: 'running', attached: true, startedAt: new Date().toISOString(),
    }));
    expect(renderSidebar({}, '/workspaces/feat%2Falpha', terminals)).toContain(`· ${summary}`);
  });

  it.each([
    { state: 'idle', attached: true, recentOutput: false, status: /Chat open/ },
    { state: 'closing', attached: false, recentOutput: true, status: /Session closing/ },
    { state: 'working', attached: true, recentOutput: true, status: /Codex working/ },
  ])('shows the correct status for a $state CLI', ({ attached, recentOutput, status }) => {
    const now = Date.now();
    const route = '/workspaces/feat%2Falpha/board';
    const html = renderSidebar({ places: new Map([['feat/alpha', { route, openedAt: now }]]) }, route, [{
      id: 'terminal-alpha', workspace: 'feat/alpha', target: 'codex', label: 'Codex', cwd: '/path/to/alpha',
      state: 'running', attached, startedAt: new Date(now - 60_000).toISOString(),
      lastOutputAt: new Date(now - (recentOutput ? 1_000 : 60_000)).toISOString(),
    }]);
    const recent = html.match(/<section aria-label="Workspace list".*?<\/section>/)?.[0];
    expect(recent).toMatch(status);
  });
});

describe('RepositoriesToggle', () => {
  it('renders a button with size-6 and GitBranch icon', () => {
    const html = renderToStaticMarkup(
      createElement(RepositoriesToggle, {
        open: false,
        needsPreparing: false,
        branchChanged: false,
        onToggle: () => {},
      })
    );
    expect(html).toContain('<button');
    expect(html).toContain('data-slot="icon-button"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('Show repos');
  });

  it('reflects open state and shows amber dot when preparing is needed', () => {
    const html = renderToStaticMarkup(
      createElement(RepositoriesToggle, {
        open: true,
        needsPreparing: true,
        branchChanged: false,
        onToggle: () => {},
      })
    );
    expect(html).toContain('aria-expanded="true"');
    expect(html).toContain('Hide repos');
    expect(html).toContain('bg-warning-foreground');
  });

  it('shows indicator when branch has changed/drifted', () => {
    const html = renderToStaticMarkup(
      createElement(RepositoriesToggle, {
        open: false,
        needsPreparing: false,
        branchChanged: true,
        onToggle: () => {},
      })
    );
    expect(html).toContain('is on a different branch');
    expect(html).toContain('bg-warning-foreground');
  });
});

describe('AppSidebar - workspaces and pin controls', () => {
  it('marks pinned cards and removes the marker, action and cycle destination after unpinning', () => {
    floatingChatStore.openCli('feat/alpha');
    floatingChatStore.addTab('feat/beta');
    const hint = 'Kept at the top while you work in it. Alt+↑/↓ moves between these.';
    const cycleDown = () => resolveWorkspaceShortcut({
      event: { key: 'ArrowDown', altKey: true, ctrlKey: false, metaKey: false },
      openTabs: floatingChatStore.getState().openTabs,
      activeTab: 'feat/alpha',
      pathname: '/workspaces/feat%2Falpha/board',
    });

    const pinned = renderSidebar();
    expect(pinned.match(new RegExp(`aria-label="${hint.replace('+', '\\+')}"`, 'g'))).toHaveLength(2);
    expect(pinned).toContain('aria-label="Unpin Feature Beta"');
    expect(cycleDown()?.targetBranch).toBe('feat/beta');

    floatingChatStore.removeTab('feat/beta');
    const unpinned = renderSidebar();
    expect(unpinned.split(`aria-label="${hint}"`)).toHaveLength(2);
    expect(unpinned).toContain('aria-label="Unpin Feature Alpha"');
    expect(unpinned).not.toContain('aria-label="Unpin Feature Beta"');
    expect(unpinned).not.toContain('data-sidebar-session="feat/beta"');
    expect(unpinned).toContain('data-sidebar-workspace="feat/beta"');
    expect(cycleDown()).toBeNull();
  });

  it('renders one workspace list in tab order', () => {
    floatingChatStore.openCli('feat/alpha');
    floatingChatStore.addTab('feat/beta');

    const html = renderSidebar();

    expect(html).toContain('aria-expanded="true"');
    expect(html).toContain('Workspaces');
    expect(html.match(/data-sidebar-workspace="feat\/alpha"/g)).toHaveLength(1);
    expect(html.indexOf('data-sidebar-workspace="feat/alpha"')).toBeLessThan(html.indexOf('data-sidebar-workspace="feat/beta"'));
  });

  it('makes the Unpin button discoverable on the active session', () => {
    floatingChatStore.openCli('feat/alpha');
    floatingChatStore.addTab('feat/beta');

    const html = renderSidebar({ activeWsId: 'feat/alpha' }, '/workspaces/feat%2Falpha');

    // Both pinned workspaces have Unpin buttons
    expect(html).toContain('aria-label="Unpin Feature Alpha"');
    expect(html).toContain('aria-label="Unpin Feature Beta"');

    expect(html).toContain('opacity-100');
    // On inactive session, action container has opacity-0
    expect(html).toContain('opacity-0');

    // Resume chat and Unpin show their words; the repository toggle stays an icon after them, at the card's end
    const resumeBtnIdx = html.indexOf('aria-label="Resume chat for Feature Alpha"');
    const unpinBtnIdx = html.indexOf('aria-label="Unpin Feature Alpha"');
    const repoToggleIdx = html.indexOf('aria-label="Show repos"');
    expect(resumeBtnIdx).toBeGreaterThan(-1);
    expect(unpinBtnIdx).toBeGreaterThan(resumeBtnIdx);
    expect(repoToggleIdx).toBeGreaterThan(unpinBtnIdx);
    expect(html.slice(resumeBtnIdx, unpinBtnIdx)).toContain('Resume chat</button>');
    expect(html.slice(unpinBtnIdx, repoToggleIdx)).toContain('Unpin</button>');
  });

  it('moves shortcuts and repository information to the tooltip', () => {
    floatingChatStore.openCli('feat/alpha');
    const html = renderSidebar({ activeWsId: 'feat/alpha' }, '/workspaces/feat%2Falpha');
    expect(html).not.toContain('>1 repo<');
    expect(html).not.toContain('>Alt+1<');
  });

  it('renders discoverable Unpin button in rail mode for active session', () => {
    storage.set(DOCKED_KEY, 'false');
    floatingChatStore.openCli('feat/alpha');
    floatingChatStore.addTab('feat/beta');

    const html = renderSidebar({ activeWsId: 'feat/alpha' }, '/workspaces/feat%2Falpha');

    // Rail mode aside rendered
    expect(html).toContain('w-14');
    expect(html).toContain('aria-label="Open sessions"');

    // Rail mode Unpin button on active session is discoverable (opacity-90)
    expect(html).toContain('opacity-90');
    expect(html).toContain('aria-label="Unpin Feature Alpha"');
  });

  it('removes the workspace from openTabs when unpinned', () => {
    floatingChatStore.openCli('feat/alpha');
    floatingChatStore.addTab('feat/beta');
    expect(floatingChatStore.getState().openTabs).toEqual(['feat/alpha', 'feat/beta']);

    floatingChatStore.removeTab('feat/alpha');
    expect(floatingChatStore.getState().openTabs).toEqual(['feat/beta']);
  });

  it('omits Open Sessions section entirely when openTabs is empty', () => {
    const html = renderSidebar({ activeWsId: 'feat/alpha' }, '/workspaces/feat%2Falpha');
    expect(html).not.toContain('Open Sessions');
    expect(html).not.toContain('aria-label="Open sessions list"');
  });

  it('omits CLI history button when workspace is archived', () => {
    const archivedWorkspace: Feature = {
      ...mockWorkspaces[0]!,
      archivedAt: '2026-10-10T10:00:00Z',
    };
    floatingChatStore.openCli('feat/alpha');

    const html = renderSidebar(
      {
        workspaces: [archivedWorkspace, mockWorkspaces[1]!],
        activeWsId: 'feat/alpha',
      },
      '/workspaces/feat%2Falpha'
    );

    expect(html).toContain('aria-label="Unpin Feature Alpha"');
    expect(html).not.toContain('Resume CLI chat for feat/alpha');
  });

  it('filters open sessions when initialSearch is provided', () => {
    floatingChatStore.openCli('feat/alpha');
    floatingChatStore.addTab('feat/beta');

    // Filter matching only Alpha
    const htmlMatchingAlpha = renderSidebar({
      activeWsId: 'feat/alpha',
      initialSearch: 'Alpha',
    });

    expect(htmlMatchingAlpha).toContain('data-sidebar-session="feat/alpha"');
    expect(htmlMatchingAlpha).not.toContain('data-sidebar-session="feat/beta"');
    expect(htmlMatchingAlpha).toContain('aria-label="Unpin Feature Alpha"');
    expect(htmlMatchingAlpha).not.toContain('aria-label="Unpin Feature Beta"');
    expect(htmlMatchingAlpha).not.toContain('No workspaces match');

    // Filter matching neither
    const htmlMatchingNone = renderSidebar({
      activeWsId: 'feat/alpha',
      initialSearch: 'NonExistentXYZ',
    });

    expect(htmlMatchingNone).not.toContain('data-sidebar-session="feat/alpha"');
    expect(htmlMatchingNone).not.toContain('data-sidebar-session="feat/beta"');
    expect(htmlMatchingNone).toContain('No workspaces match');
  });

  it('renders filter search toolbar above the workspace cards', () => {
    floatingChatStore.openCli('feat/alpha');

    const html = renderSidebar({ activeWsId: 'feat/alpha' });
    const searchIdx = html.indexOf('placeholder="Filter..."');
    const openSessionsIdx = html.indexOf('data-sidebar-workspaces');

    expect(searchIdx).toBeGreaterThan(-1);
    expect(openSessionsIdx).toBeGreaterThan(-1);
    expect(searchIdx).toBeLessThan(openSessionsIdx);
  });

  it('filters open sessions and workspaces by repository name', () => {
    floatingChatStore.openCli('feat/alpha');
    floatingChatStore.addTab('feat/beta');

    const html = renderSidebar({
      activeWsId: 'feat/alpha',
      initialSearch: 'repo-a',
    });

    // Matches Alpha whose repos contains repo-a
    expect(html).toContain('data-sidebar-session="feat/alpha"');
    expect(html).not.toContain('data-sidebar-session="feat/beta"');
  });
});

describe('AppSidebar - Active and Archived lists', () => {
  const archivedAlpha: Feature = { ...mockWorkspaces[0]!, archivedAt: '2026-10-10T10:00:00Z' };
  const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pressed = (html: string, label: string) => new RegExp(`aria-pressed="true"[^>]*>${escapeRegExp(label)}<`).test(html);

  it('opens on the archived list when an archived workspace is on screen', () => {
    const html = renderSidebar({ workspaces: [archivedAlpha, mockWorkspaces[1]!], activeWsId: 'feat/alpha' }, '/workspaces/feat%2Falpha/overview');

    expect(html).toContain('aria-label="Which workspaces to list"');
    expect(pressed(html, 'Archived (1)')).toBe(true);
    expect(pressed(html, 'Active (1)')).toBe(false);
  });

  it('opens on the active list from an active workspace, and still offers the way to the archived one', () => {
    const html = renderSidebar({ workspaces: [archivedAlpha, mockWorkspaces[1]!], activeWsId: 'feat/beta' }, '/workspaces/feat%2Fbeta/plan');

    expect(pressed(html, 'Active (1)')).toBe(true);
    expect(html).toContain('Archived (1)');
    expect(pressed(html, 'Archived (1)')).toBe(false);
  });

  it('shows the active list from any page that is not a workspace', () => {
    const html = renderSidebar({ workspaces: [archivedAlpha, mockWorkspaces[1]!], activeWsId: null }, '/overview');

    expect(pressed(html, 'Active (1)')).toBe(true);
  });

  it('offers no switch while nothing is archived', () => {
    const html = renderSidebar();

    expect(html).not.toContain('Which workspaces to list');
    expect(html).not.toContain('Show archived');
  });

  it('lists a workspace from the other list when it is searched for', () => {
    // On the archived list, an active workspace that matches the search is still listed, so it can be reached.
    const html = renderSidebar({ workspaces: [archivedAlpha, mockWorkspaces[1]!], activeWsId: 'feat/alpha', initialSearch: 'Beta' }, '/workspaces/feat%2Falpha/overview');

    expect(html).toContain('Feature Beta');
    expect(html).not.toContain('No workspaces match');
  });
});

describe('AppSidebar - Administration', () => {
  it('keeps Administration with Skills & agents in view and purges legacy clutter', () => {
    const html = renderSidebar({}, '/overview');

    expect(html).toContain('Administration');
    expect(html).toContain('aria-label="Skills &amp; agents"');
    expect(html).not.toContain('aria-label="Projects"');
    expect(html).not.toContain('aria-label="Workrooms"');
    expect(html).not.toContain('aria-label="Strategies"');
    expect(html).not.toContain('Advanced tools');
  });
});


describe('AppSidebar - rail, sheet and dock', () => {
  it('keeps a saved rail choice, with Jump to among its icons', () => {
    storage.set(DOCKED_KEY, 'false');
    const html = renderSidebar({}, '/overview');

    expect(html).toContain('data-sidebar="rail"');
    expect(html).toContain('w-14');
    expect(html).toContain('aria-label="Jump to a workspace"');
    expect(html).toContain('aria-keyshortcuts="Control+k Meta+k"');
    expect(html).toContain('aria-label="Show workspaces (z)"');
    // The full list is not in the page until it is opened as a sheet.
    expect(html).not.toContain('data-sidebar="full"');
    expect(html).not.toContain('placeholder="Filter..."');
  });

  it('mounts the Jump to dialog once, in the rail too, so the shortcut works there', () => {
    storage.set(DOCKED_KEY, 'false');
    const html = renderSidebar({}, '/overview');

    expect(html.match(/<dialog/g)).toHaveLength(1);
    expect(html).toContain('aria-labelledby="quick-switch-title"');
  });

  it('docks the full list on a first wide visit, and offers to collapse it', () => {
    storage.clear();
    const html = renderSidebar({}, '/overview');

    expect(html).toContain('data-sidebar="full"');
    expect(html).not.toContain('data-sidebar="rail"');
    expect(html).toContain('Collapse (z)');
    expect(html).not.toContain('Keep the sidebar open');
    expect(html.match(/<dialog/g)).toHaveLength(1);
  });

  it('ignores the old collapsed choice', () => {
    storage.clear();
    storage.set('ctxspace_sidebar_collapsed', 'false');

    expect(renderSidebar({}, '/overview')).toContain('data-sidebar="full"');
  });

  it('never docks in a narrow window, even when it was pinned on a wide one', () => {
    matchesQuery = () => false;
    const html = renderSidebar({}, '/overview');

    expect(html).toContain('data-sidebar="rail"');
    expect(html).not.toContain('data-sidebar="full"');
    expect(html).not.toContain('Collapse (z)');
  });

  it('shows the phone its full list with no rail, pin or collapse', () => {
    matchesQuery = (query) => query.includes('max-width: 767px');
    storage.clear();
    const html = renderSidebar({}, '/overview');

    // The phone shows only its top bar; its sheet is closed.
    expect(html).not.toContain('data-sidebar="rail"');
    expect(html).toContain('Open navigation');
  });
});
