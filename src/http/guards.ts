/**
 * @module http/guards
 * What a request has to pass before any route sees it: it comes from this computer, from one of the app's own pages, and
 * does not change an archived workspace. Also counts the requests when a performance check asks for it.
 */

import type { Hono } from 'hono';
import { cors } from 'hono/cors';

import { loadConfig } from '../core/workspace/config.js';
import { countRequest, installPerfCounters, resetPerfCounters, snapshotPerfCounters } from '../core/app/perf-counters.js';
import { loadFeatureConfig } from '../core/workspace/workspace.js';
import { ArchivedWorkspaceError, assertWorkspaceActive } from '../core/workspace/archive-guard.js';
import { errorResponse, hasExactDashboardOrigin, hasTrustedLocalOrigin, resolveWorkspacePath } from './request.js';

// --- host guard: DNS rebinding protection ---
function isAllowedHost(hostHeader: string | undefined): boolean {
  if (!hostHeader) return true; // Internal Hono programmatic invocations / test requests
  const hostname = hostHeader.startsWith('[')
    ? hostHeader.slice(1, hostHeader.indexOf(']'))
    : hostHeader.split(':')[0]?.toLowerCase() ?? '';
  return ['localhost', '127.0.0.1', '::1'].includes(hostname);
}

// Cross-site and cross-origin guard for /api/*, to defend against forged requests from untrusted web pages: a page of
// another site, or the sandboxed frame of an HTML document (an opaque origin, `Origin: null`), which runs its scripts.
//  - Every request the browser says is cross-site (`Sec-Fetch-Site`) is refused unless it names an app origin, because some GETs
//    do work (a fetch, the news record, a migration) and a page can send them without being able to read the answer: an <img>
//    or a no-cors fetch carries no Origin at all. The CORS allowance below does not stop that: it only decides what a page may read.
//  - A mutating method is refused when it is cross-site at all, and when its Origin or Referer is not a local one.
// A request with no Sec-Fetch-Site (the CLI, the MCP server, curl: not a browser) and one that is same-origin or same-site
// (the dashboard, also the Vite dev server on localhost reaching the backend on localhost) pass as before.
function hasAppOrigin(origin: string | undefined, requestUrl: string): boolean {
  return hasTrustedLocalOrigin(origin) || hasExactDashboardOrigin(origin, requestUrl);
}

// Archived workspaces keep a readable record. Routes that change repositories
// or start processes refuse them here, before any handler runs; the core
// operations refuse them too, so CLI and MCP callers get the same answer.
const ARCHIVE_REFUSED_ACTIONS = new Set([
  'launch', 'terminal', 'stream', 'resume', 'sync', 'commit', 'push', 'finish', 'isolate', 'repo',
  'verify', 'migrate', 'update-spec', 'domain-packs', 'services', 'orchestrators', 'changes', 'pull-requests',
  'dashboard',
]);

/** The workspace action a mutating request targets, when archive must refuse it. */
export function archiveRefusedAction(method: string, requestPath: string): { id: string; action: string } | null {
  if (!['POST', 'PUT', 'DELETE', 'PATCH'].includes(method)) return null;
  const segments = requestPath.split('/');
  // ['', 'api', 'workspace', ':id', ':action', ...rest]
  if (segments[1] !== 'api' || segments[2] !== 'workspace' || segments.length < 5) return null;
  const action = segments[4] ?? '';
  if (!ARCHIVE_REFUSED_ACTIONS.has(action)) return null;
  // Stopping is how an archived workspace's leftovers are cleaned up.
  if ((action === 'services' || action === 'orchestrators') && segments.slice(5).includes('stop')) return null;
  let id: string;
  try {
    id = decodeURIComponent(segments[3] ?? '');
  } catch {
    return null;
  }
  return id ? { id, action } : null;
}

function operationLabel(action: string): string {
  switch (action) {
    case 'launch': case 'terminal': case 'stream': case 'resume': return 'start assistant sessions';
    case 'services': case 'orchestrators': return 'start services';
    case 'isolate': return 'prepare repositories for editing';
    case 'repo': return 'add repositories';
    case 'changes': return 'change files';
    case 'verify': return 'run verification';
    case 'dashboard': return 'change the dashboard';
    default: return action.replace(/-/g, ' ');
  }
}

/** Mounted first, so that every other route is behind them. */
export function registerGuards(app: Hono): void {
  // Enable CORS for the local GUI only. This server can spawn processes, run
  // package installs and delete worktrees, so a wildcard origin would let any
  // web page the developer has open drive it cross-origin.
  app.use(
    '/api/*',
    cors({
      credentials: true,
      origin: (origin, c) => {
        // No Origin header → same-origin or a non-browser client (CLI/desktop).
        if (!origin) return origin;
        if (c.req.path.startsWith('/api/workrooms/')) {
          return hasExactDashboardOrigin(origin, c.req.url) ? origin : null;
        }
        try {
          const { hostname } = new URL(origin);
          const isLocal =
            hostname === 'localhost' ||
            hostname === '127.0.0.1' ||
            hostname === '::1' ||
            hostname === '[::1]';
          return isLocal ? origin : null;
        } catch {
          return null;
        }
      },
    }),
  );

  app.use('*', async (c, next) => {
    const host = c.req.header('host');
    if (!isAllowedHost(host)) {
      return c.text('Forbidden: invalid Host header', 403);
    }
    await next();
  });

  // Work counters for the performance rule checks in perf/. Off unless
  // CONTEXTSPACE_PERF_COUNTERS=1, so normal runs register nothing here.
  if (installPerfCounters()) {
    app.use('/api/*', async (c, next) => {
      if (c.req.path.startsWith('/api/perf/')) return next();
      await countRequest(c.req.method, c.req.path, c.req.raw.signal, () => next());
    });
    app.get('/api/perf/counters', (c) => {
      const snapshot = snapshotPerfCounters();
      if (c.req.query('reset') === '1') resetPerfCounters();
      return c.json(snapshot);
    });
  }

  app.use('/api/*', async (c, next) => {
    const secFetchSite = c.req.header('sec-fetch-site');
    const origin = c.req.header('origin');
    if (secFetchSite === 'cross-site' && !hasAppOrigin(origin, c.req.url)) {
      return c.json({ error: 'Forbidden cross-site request.' }, 403);
    }
    if (['POST', 'PUT', 'DELETE', 'PATCH'].includes(c.req.method)) {
      if (secFetchSite === 'cross-site') {
        return c.json({ error: 'Forbidden cross-site request.' }, 403);
      }
      if (origin && !hasTrustedLocalOrigin(origin)) {
        return c.json({ error: 'Forbidden cross-origin request.' }, 403);
      }
      const referer = c.req.header('referer');
      if (referer && !hasTrustedLocalOrigin(referer)) {
        return c.json({ error: 'Forbidden cross-origin referer.' }, 403);
      }
    }
    await next();
  });

  app.use('/api/workspace/*', async (c, next) => {
    const target = archiveRefusedAction(c.req.method, c.req.path);
    if (target) {
      try {
        const config = await loadConfig();
        const feature = await loadFeatureConfig(resolveWorkspacePath(config.workspacesDir, target.id));
        assertWorkspaceActive(feature, operationLabel(target.action));
      } catch (error) {
        if (error instanceof ArchivedWorkspaceError) return errorResponse(c, error);
        // Anything else (unknown workspace, bad path) is the handler's to report.
      }
    }
    await next();
  });
}
