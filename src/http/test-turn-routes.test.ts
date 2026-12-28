import { Hono } from 'hono';
import { beforeEach, expect, it, vi } from 'vitest';
import { runTestsNow, testTurnHolder, waitingTestRuns } from '../core/workspace/test-turn.js';
import { PathAccessError } from './request.js';
import { registerTestTurnRoutes } from './test-turn-routes.js';

vi.mock('../core/workspace/test-turn.js');

const app = new Hono();
registerTestTurnRoutes(app, async (id) => {
  if (id.includes('..')) throw new PathAccessError('Outside the workspaces folder.');
  return id === 'mine' ? '/w/mine' : null;
});
const run = { id: '123e4567-e89b-42d3-a456-426614174000', repos: ['api'], since: '2026-12-28T10:00:00Z' };

beforeEach(() => vi.resetAllMocks());

it('lists what waits in the workspace and for whom', async () => {
  vi.mocked(waitingTestRuns).mockResolvedValue([run]);
  vi.mocked(testTurnHolder).mockResolvedValue({ workspace: 'other', since: run.since });
  expect(await (await app.request('/api/workspace/mine/test-turn')).json()).toMatchObject({ waiting: [run], holder: { workspace: 'other' } });
  expect((await app.request('/api/workspace/none/test-turn')).status).toBe(404);
});

it('starts one run, and refuses an id that is not one', async () => {
  vi.mocked(runTestsNow).mockResolvedValue(true);
  expect(await (await app.request(`/api/workspace/mine/test-turn/${run.id}/run-now`, { method: 'POST' })).json()).toEqual({ requested: true });
  expect(runTestsNow).toHaveBeenCalledWith('/w/mine', run.id);
  expect((await app.request('/api/workspace/mine/test-turn/..%2Fx/run-now', { method: 'POST' })).status).toBe(400);
  expect(runTestsNow).toHaveBeenCalledTimes(1);
});

it('refuses a workspace id that leads out of the folder', async () => {
  expect((await app.request('/api/workspace/..%2Ffoo/test-turn')).status).toBe(400);
  expect((await app.request(`/api/workspace/..%2Ffoo/test-turn/${run.id}/run-now`, { method: 'POST' })).status).toBe(400);
  expect(runTestsNow).not.toHaveBeenCalled();
});
