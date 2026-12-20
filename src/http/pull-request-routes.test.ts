import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { Hono } from 'hono';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { registerPullRequestRoutes } from './pull-request-routes.js';

describe('pull request routes', () => {
  const app = new Hono();
  // A workspace with no repositories: its manifest reads, and it has no NexusFlow.
  let known = '';
  beforeAll(async () => {
    known = await fs.mkdtemp(path.join(os.tmpdir(), 'pr-routes-'));
    await fs.writeFile(path.join(known, 'contextspace.json'), JSON.stringify({ name: 'known', branchName: 'known', repos: [] }));
  });
  afterAll(async () => { await fs.rm(known, { recursive: true, force: true }); });
  registerPullRequestRoutes(app, async (id) => (id === 'known' ? known : null));
  const merge = (workspace: string, body: unknown) => app.request(`/api/workspace/${workspace}/pull-requests/NexusFlow/562/merge`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });

  it('answers 404 for a workspace it does not know', async () => {
    const res = await app.request('/api/workspace/unknown/pull-requests');
    expect(res.status).toBe(404);
  });

  it('merges only with the full id of the head that was shown and a known way to merge', async () => {
    const short = await merge('known', { headSha: 'abc123', method: 'merge' });
    expect(short.status).toBe(400);
    expect((await short.json()).error).toBe('Give the full commit id of the head that was shown.');
    const odd = await merge('known', { headSha: 'a'.repeat(40), method: 'force', base: 'main', hostRepo: 'o/r' });
    expect(odd.status).toBe(400);
    const extra = await merge('known', { headSha: 'a'.repeat(40), method: 'merge', base: 'main', hostRepo: 'o/r', admin: true });
    expect(extra.status).toBe(400);
  });

  it('says when the workspace has no such repository', async () => {
    const res = await merge('known', { headSha: 'a'.repeat(40), method: 'merge', base: 'main', hostRepo: 'o/r' });
    expect(res.status).toBe(404);
    expect((await res.json()).error).toBe('This workspace has no repository called NexusFlow.');
  });

  it('answers 500 when something unexpected fails', async () => {
    const broken = new Hono();
    registerPullRequestRoutes(broken, async () => { throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' }); });
    const res = await broken.request('/api/workspace/any/pull-requests');
    expect(res.status).toBe(500);
  });
});
