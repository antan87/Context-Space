import { describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import { z } from 'zod';
import { ArchivedWorkspaceError } from '../core/workspace/archive-guard.js';
import { PathAccessError } from './request.js';
import {
  HttpJsonError,
  formatZodIssue,
  parseJsonBody,
  resolveWorkspaceMiddleware,
  workspaceRoute,
  type WorkspaceRouteVariables,
} from './workspace-middleware.js';

describe('http/workspace-middleware', () => {
  it('resolves workspace paths and returns 404 for unknown workspaces', async () => {
    const app = new Hono();
    const resolve = async (id: string) => (id === 'demo' ? '/tmp/ws/demo' : null);
    app.get('/api/workspace/:id/ping', workspaceRoute(resolve, async (root) => ({ root })));

    const ok = await app.request('/api/workspace/demo/ping');
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ root: '/tmp/ws/demo' });

    const missing = await app.request('/api/workspace/unknown/ping');
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ error: 'Workspace not found.' });
  });

  it('validates JSON bodies with Zod 4 and maps invalid JSON or schema errors to 400', async () => {
    const app = new Hono();
    const schema = z.object({ title: z.string().min(1), count: z.number().int().positive() }).strict();
    const resolve = async () => '/tmp/ws/demo';
    app.post('/api/workspace/:id/items', workspaceRoute(resolve, async (_root, c) => {
      const body = await parseJsonBody(c, schema);
      return { ok: true, body };
    }));

    const badJson = await app.request('/api/workspace/demo/items', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{not-json',
    });
    expect(badJson.status).toBe(400);
    expect(await badJson.json()).toEqual({ error: 'The request must be JSON.' });

    const badSchema = await app.request('/api/workspace/demo/items', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'ok', count: -1 }),
    });
    expect(badSchema.status).toBe(400);
    expect((await badSchema.json()).error).toContain('count:');

    const valid = await app.request('/api/workspace/demo/items', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'ok', count: 3 }),
    });
    expect(valid.status).toBe(200);
    expect(await valid.json()).toEqual({ ok: true, body: { title: 'ok', count: 3 } });
  });

  it('maps HttpJsonError, PathAccessError, ArchivedWorkspaceError, and custom onError cleanly', async () => {
    const app = new Hono();
    const resolve = async (id: string) => {
      if (id === 'escape') throw new PathAccessError('Escaped workspace');
      return '/tmp/ws/demo';
    };
    app.get('/api/workspace/:id/archived', workspaceRoute(resolve, async () => {
      throw new ArchivedWorkspaceError('demo', 'be modified');
    }));
    app.get('/api/workspace/:id/custom', workspaceRoute(resolve, async () => {
      throw new HttpJsonError(422, 'Unprocessable', { code: 'bad_state' });
    }));
    app.get('/api/workspace/:id/mapped', workspaceRoute(resolve, async () => {
      throw new Error('domain boom');
    }, {
      onError: (c, error) => (error instanceof Error && error.message === 'domain boom'
        ? c.json({ error: 'mapped' }, 409)
        : undefined),
    }));

    const escaped = await app.request('/api/workspace/escape/archived');
    expect(escaped.status).toBe(400);
    expect(await escaped.json()).toEqual({ error: 'Escaped workspace' });

    const archived = await app.request('/api/workspace/demo/archived');
    expect(archived.status).toBe(409);
    const archivedBody = await archived.json();
    expect(archivedBody).toMatchObject({ code: 'WORKSPACE_ARCHIVED' });
    expect(archivedBody.error).toContain('Workspace "demo" is archived');

    const custom = await app.request('/api/workspace/demo/custom');
    expect(custom.status).toBe(422);
    expect(await custom.json()).toEqual({ error: 'Unprocessable', code: 'bad_state' });

    const mapped = await app.request('/api/workspace/demo/mapped');
    expect(mapped.status).toBe(409);
    expect(await mapped.json()).toEqual({ error: 'mapped' });
  });

  it('attaches workspaceId and workspacePath via resolveWorkspaceMiddleware', async () => {
    const app = new Hono<{ Variables: WorkspaceRouteVariables }>();
    app.use('/api/workspace/:id/*', resolveWorkspaceMiddleware(async (id) => (id === 'ws-1' ? '/tmp/ws-1' : null)));
    app.get('/api/workspace/:id/info', (c) => c.json({
      id: c.get('workspaceId'),
      path: c.get('workspacePath'),
    }));

    const res = await app.request('/api/workspace/ws-1/info');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ id: 'ws-1', path: '/tmp/ws-1' });

    const notFound = await app.request('/api/workspace/other/info');
    expect(notFound.status).toBe(404);
  });

  it('formats root-level and nested Zod issues cleanly', () => {
    const parsed = z.object({ nested: z.object({ id: z.string().min(1) }) }).safeParse({ nested: { id: '' } });
    expect(parsed.success).toBe(false);
    if (!parsed.success) {
      expect(formatZodIssue(parsed.error)).toMatch(/^nested\.id:/);
    }
  });
});
