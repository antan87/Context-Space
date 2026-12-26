import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect } from 'vitest';
import { locators, type Locator } from 'vitest/browser';
import { boardFile, planFile, whatsNew } from '../../e2e/planData.ts';
import '../index.css';

declare module 'vitest/browser' {
  interface LocatorSelectors {
    /** What a CSS selector finds, for the few things that have no role or words of their own. */
    css(selector: string): Locator;
  }
}
locators.extend({ css: (selector: string) => selector });

/** What a pretend server got: the parts of the path that the `*`s of its route stand for, and the JSON that was sent. */
export interface ScreenRequest { method: string; path: string; parts: string[]; body: unknown }
type Answer = object | ((request: ScreenRequest) => unknown);

/** An answer with another status than 200. */
export class Refusal {
  readonly status: number;
  readonly body: object;
  constructor(status: number, body: object) {
    this.status = status;
    this.body = body;
  }
}

/** What the server says about a workspace in which nothing has happened yet. */
const quietWorkspace: Record<string, Answer> = {
  '/api/workspace/*/plan': planFile(),
  '/api/workspace/*/board': boardFile(),
  '/api/workspace/*/roads': { roads: null },
  '/api/workspace/*/news': whatsNew(),
  '/api/workspace/*/files': { files: [], truncated: false, errors: [] },
  '/api/workspace/*/changes': { changes: [] },
  '/api/workspace/*/line-notes': { notes: [] },
  '/api/workspace/*/questions': [],
  '/api/workspace/*/knowledge': { content: '' },
  '/api/workspace/*/documents/catalog': { items: [] },
  '/api/workspace/*/documents/repo-recent': { items: [] },
  '/api/workspace/*/incoming': () => ({ at: new Date().toISOString(), repos: [] }),
  '/api/workspace/*/recent-commits': () => ({ at: new Date().toISOString(), from: new Date(Date.now() - 3 * 86_400_000).toISOString(), commits: [] }),
  '/api/workspace/*/work': {
    guidance: { version: 1, revision: 1, workType: 'feature', size: 'standard', assignment: { stage: 'implement', objective: '', expectedOutput: '', stopCondition: '' }, documents: [] },
    lifecycle: null, assignment: '', sharedDocuments: [],
  },
};

const browserFetch = window.fetch;
const unanswered = new Set<string>();
let shown: { root: Root; place: HTMLElement } | undefined;

afterEach(() => {
  shown?.root.unmount();
  shown?.place.remove();
  shown = undefined;
  window.fetch = browserFetch;
  localStorage.clear();
  sessionStorage.clear();
  const forgotten = [...unanswered];
  unanswered.clear();
  // The app asks again after 1, 2 and 4 seconds, so a forgotten answer makes a test slow long before it fails.
  expect(forgotten, 'Requests this test has no answer for').toEqual([]);
});

/**
 * Answers the screen's requests, by default as for a workspace in which nothing has happened yet. A route is a path in
 * which `*` stands for one part, and the last one that fits answers.
 */
export function answerRequests(routes: Record<string, Answer>): void {
  const known = [...Object.entries(quietWorkspace), ...Object.entries(routes)].reverse().map(([path, answer]) => ({
    fits: new RegExp(`^${path.split('*').map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('([^/]+)')}$`), answer,
  }));
  window.fetch = async (input, init) => {
    const { pathname } = new URL(input instanceof Request ? input.url : input, location.href);
    if (!pathname.startsWith('/api/')) return browserFetch(input, init);
    const route = known.find(({ fits }) => fits.test(pathname));
    if (!route) {
      unanswered.add(pathname);
      return Response.json({ error: 'Not answered by this test.' }, { status: 404 });
    }
    const parts = route.fits.exec(pathname)!.slice(1).map(decodeURIComponent);
    const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    const answer: unknown = typeof route.answer === 'function'
      ? await (route.answer as (request: ScreenRequest) => unknown)({ method: init?.method ?? 'GET', path: pathname, parts, body })
      : route.answer;
    return answer instanceof Refusal ? Response.json(answer.body, { status: answer.status }) : Response.json(answer);
  };
}

/** Draws a screen as the app does, at an address of the app, and gives back what the app remembers of the server's answers. */
export function show(screen: ReactNode, address = '/'): QueryClient {
  const place = document.body.appendChild(document.createElement('div'));
  place.style.cssText = 'height: 100vh; display: flex; flex-direction: column';
  const root = createRoot(place);
  shown = { root, place };
  const client = new QueryClient();
  root.render(
    <StrictMode>
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[address]}>{screen}</MemoryRouter>
      </QueryClientProvider>
    </StrictMode>,
  );
  return client;
}
