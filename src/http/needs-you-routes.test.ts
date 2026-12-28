import { access, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Hono } from 'hono';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const workspaceNeedsMock = vi.fn();
vi.mock('../core/questions/needs-you.js', () => ({
  workspaceNeeds: (...args: unknown[]) => workspaceNeedsMock(...args),
}));

import { NEEDS_YOU_CONCURRENCY, registerNeedsYouRoute } from './needs-you-routes.js';

describe('GET /api/needs-you concurrency and isolation', () => {
  beforeEach(() => {
    workspaceNeedsMock.mockReset();
  });

  it('caps in-flight resolutions at NEEDS_YOU_CONCURRENCY, deduplicates, skips failures, and preserves order', async () => {
    let active = 0;
    let peak = 0;
    const ids = Array.from({ length: 30 }, (_, index) => `ws-${String(index).padStart(2, '0')}`);

    workspaceNeedsMock.mockImplementation(async (id: string) => {
      active += 1;
      peak = Math.max(peak, active);
      try {
        await new Promise((resolve) => setTimeout(resolve, id.endsWith('0') ? 15 : 5));
        if (id === 'ws-05') throw new Error('unreadable');
        return {
          workspaceId: id,
          questions: [],
          proposals: [],
          failedChecks: [],
          closedByAi: [],
        };
      } finally {
        active -= 1;
      }
    });

    const app = new Hono();
    registerNeedsYouRoute(app, async (id) => (id === 'ws-02' ? null : `/mock/${id}`));

    const query = [...ids, 'ws-00', 'ws-01'].join(',');
    const response = await app.request(`/api/needs-you?workspaces=${encodeURIComponent(query)}`);
    expect(response.status).toBe(200);
    const body = (await response.json()) as { workspaces: Array<{ workspaceId: string }> };

    expect(peak).toBeGreaterThan(1);
    expect(peak).toBeLessThanOrEqual(NEEDS_YOU_CONCURRENCY);
    expect(workspaceNeedsMock).toHaveBeenCalledTimes(29);
    const returnedIds = body.workspaces.map((entry) => entry.workspaceId);
    expect(returnedIds).toEqual(ids.filter((id) => id !== 'ws-02' && id !== 'ws-05'));
  });
});

describe('DELETE /api/workspace/:id/goal-reached', () => {
  it('takes the report of an AI back, and answers 404 for a workspace that is not there', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'goal-route-'));
    try {
      const file = path.join(root, '.contextspace', 'goal-reached.json');
      await mkdir(path.dirname(file));
      await writeFile(file, '{}');
      const app = new Hono();
      registerNeedsYouRoute(app, async (id) => (id === 'demo' ? root : null));
      expect((await app.request('/api/workspace/demo/goal-reached', { method: 'DELETE' })).status).toBe(200);
      await expect(access(file)).rejects.toThrow();
      expect((await app.request('/api/workspace/gone/goal-reached', { method: 'DELETE' })).status).toBe(404);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
