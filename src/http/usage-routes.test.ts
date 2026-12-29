import { Hono } from 'hono';
import { describe, expect, it, vi } from 'vitest';
import type { AccountUsageReader } from '../agent/account-usage.js';
import type { dashboardSessionAccess } from '../terminal/routes.js';
import { registerUsageRoutes } from './usage-routes.js';

function setup(session: boolean) {
  const app = new Hono();
  const accounts = { snapshot: vi.fn(() => []), refresh: vi.fn(async () => []) };
  const report = vi.fn(async (range: string) => ({ range }));
  const skills = vi.fn(async () => ({ skills: [], known: [], library: 0 }));
  registerUsageRoutes(app, accounts as unknown as AccountUsageReader, { tokens: { report } as never, skills }, { validate: () => session } as unknown as typeof dashboardSessionAccess);
  const get = (query: string, site = 'same-origin', path = 'tokens') => app.request(`/api/usage/${path}${query}`, { headers: { 'sec-fetch-site': site } });
  return { accounts, report, skills, get };
}

describe('GET /api/usage/tokens', () => {
  it('gives nothing to another site, or without a session of the window', async () => {
    const shut = setup(false);
    expect((await shut.get('?range=7d')).status).toBe(403);
    const open = setup(true);
    expect((await open.get('?range=7d', 'cross-site')).status).toBe(403);
    expect(shut.report).not.toHaveBeenCalled();
    expect(open.report).not.toHaveBeenCalled();
  });

  it('reads a week unless asked otherwise, refuses another range, and starts no agent', async () => {
    const { get, report, accounts } = setup(true);
    expect(await (await get('')).json()).toEqual({ range: '7d' });
    expect(await (await get('?range=30d')).json()).toEqual({ range: '30d' });
    expect((await get('?range=99y')).status).toBe(400);
    expect(report).toHaveBeenCalledTimes(2);
    expect(accounts.refresh).not.toHaveBeenCalled();
  });
});

describe('GET /api/usage/skills', () => {
  it('answers only the window itself', async () => {
    const shut = setup(false);
    expect((await shut.get('', 'same-origin', 'skills')).status).toBe(403);
    expect(shut.skills).not.toHaveBeenCalled();
    const open = setup(true);
    expect((await open.get('', 'cross-site', 'skills')).status).toBe(403);
    expect(await (await open.get('', 'same-origin', 'skills')).json()).toEqual({ skills: [], known: [], library: 0 });
  });
});
