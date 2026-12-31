import { Hono } from 'hono';
import { describe, expect, it, vi } from 'vitest';

import type { PhoneAccess } from '../mobile/phone-access.js';
import type { dashboardSessionAccess } from '../terminal/routes.js';
import { registerPhoneRoutes } from './phone-routes.js';

function setup(session = true, onThisComputer = true) {
  const app = new Hono();
  const state = { on: true, phones: [], pairing: { step: 'closed' } };
  const access = {
    state: vi.fn(async () => state), turn: vi.fn(async () => state), turnAway: vi.fn(async () => state), startPairing: vi.fn(async () => state), accept: vi.fn(async () => state),
    cancelPairing: vi.fn(() => state), setWorkspaces: vi.fn(async () => state), addWorkspace: vi.fn(async () => state), setApproves: vi.fn(async () => state), remove: vi.fn(async () => state),
  };
  registerPhoneRoutes(app, access as unknown as PhoneAccess, { validate: () => session } as unknown as typeof dashboardSessionAccess, undefined, async () => onThisComputer);
  const send = (method: string, path = '', body?: unknown, site = 'same-origin') => app.request(`/api/phones${path}`, {
    method, headers: { 'sec-fetch-site': site }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { access, send, state };
}

const everything = [
  ['GET', ''], ['POST', '', { on: true }], ['POST', '/away', { on: true }], ['POST', '/pairing', { workspaces: ['shop'] }], ['POST', '/pairing/accept', { checkNumber: '123456' }],
  ['DELETE', '/pairing'], ['PUT', '/p1', { workspaces: ['shop'] }], ['POST', '/p1/workspaces', { workspace: 'docs' }], ['DELETE', '/p1'],
] as const;

describe('phone routes', () => {
  it('answer only the window itself', async () => {
    const shut = setup(false);
    const open = setup();
    for (const [method, path, body] of everything) {
      expect((await shut.send(method, path, body)).status).toBe(403);
      expect((await open.send(method, path, body, 'cross-site')).status).toBe(403);
    }
    for (const { access } of [shut, open]) for (const call of Object.values(access)) expect(call).not.toHaveBeenCalled();
  });

  it('are not there, also for the window, on a computer without the part for phones', async () => {
    const { access, send } = setup(true, false);
    for (const [method, path, body] of [...everything, ['POST', '/here', {}] as const]) expect((await send(method, path, body)).status).toBe(404);
    for (const call of Object.values(access)) expect(call).not.toHaveBeenCalled();
  });

  it('pass on what the person did', async () => {
    const { access, send, state } = setup();
    for (const [method, path, body] of everything) {
      const response = await send(method, path, body);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual(state);
    }
    expect(access.turn).toHaveBeenCalledExactlyOnceWith(true);
    expect(access.turnAway).toHaveBeenCalledExactlyOnceWith(true);
    expect(access.startPairing).toHaveBeenCalledExactlyOnceWith(['shop'], undefined);
    expect(access.accept).toHaveBeenCalledExactlyOnceWith('123456');
    expect(access.cancelPairing).toHaveBeenCalledTimes(1);
    expect(access.setWorkspaces).toHaveBeenCalledExactlyOnceWith('p1', ['shop']);
    expect(access.addWorkspace).toHaveBeenCalledExactlyOnceWith('p1', 'docs');
    expect(access.remove).toHaveBeenCalledExactlyOnceWith('p1');
  });

  it('refuse what makes no sense, and say what went wrong', async () => {
    const { access, send } = setup();
    expect((await send('POST', '', { on: 'yes' })).status).toBe(400);
    expect((await send('POST', '/away', {})).status).toBe(400);
    expect((await send('POST', '/pairing', { workspaces: [] })).status).toBe(400);
    expect((await send('POST', '/pairing/accept', { checkNumber: '12' })).status).toBe(400);
    expect((await send('PUT', '/p1')).status).toBe(400);
    expect((await send('POST', '/p1/workspaces', { workspace: '' })).status).toBe(400);
    expect((await send('PUT', '/p1', { workspaces: 'some' })).status).toBe(400);
    expect((await send('PUT', '/p1', { workspaces: 'all' })).status).toBe(200);
    expect((await send('PUT', '/p1', { approves: 'yes' })).status).toBe(400);
    expect((await send('PUT', '/p1', { approves: true, workspaces: 'all' })).status).toBe(400);
    expect((await send('PUT', '/p1', { approves: true })).status).toBe(200);
    expect(access.setWorkspaces).toHaveBeenLastCalledWith('p1', 'all');
    expect(access.setApproves).toHaveBeenCalledExactlyOnceWith('p1', true);
    access.accept.mockRejectedValueOnce(new Error('This phone is no longer waiting. Make a new code.'));
    const late = await send('POST', '/pairing/accept', { checkNumber: '123456' });
    expect(late.status).toBe(409);
    expect(await late.json()).toEqual({ error: 'This phone is no longer waiting. Make a new code.' });
  });
});
