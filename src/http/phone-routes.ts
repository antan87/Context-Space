/**
 * @module http/phone-routes
 * The Settings screen's side of phone access: on or off, letting a phone in, and taking it away. A phone itself never
 * comes through here; it has its own door in src/mobile.
 */

import type { Context, Hono, MiddlewareHandler } from 'hono';
import { z } from 'zod';

import type { PhoneAccess } from '../mobile/phone-access.js';
import type { PhoneAccessShown } from '../shared/phone-access.js';
import { dashboardSessionAccess, hasDashboardSession, trustedDashboardRequest } from '../terminal/routes.js';

const workspaces = z.union([z.literal('all'), z.array(z.string().min(1).max(200)).min(1).max(500)]);
const turnInput = z.strictObject({ on: z.boolean() });
const workspacesInput = z.strictObject({ workspaces });
const workspaceInput = z.strictObject({ workspace: z.string().min(1).max(200) });
const pairingInput = z.strictObject({ workspaces, approves: z.boolean().optional() });
const phoneInput = z.union([workspacesInput, z.strictObject({ approves: z.boolean() })]);
const acceptInput = z.strictObject({ checkNumber: z.string().regex(/^\d{6}$/) });

/** Mounted behind the server's guards. */
export function registerPhoneRoutes(app: Hono, access: PhoneAccess, session = dashboardSessionAccess, here: () => void = () => undefined, onThisComputer: () => Promise<boolean> = async () => true): void {
  const requireDashboard: MiddlewareHandler = async (c, next) => {
    c.header('Cache-Control', 'no-store');
    if (!await onThisComputer()) return c.notFound();
    if (!trustedDashboardRequest(c) || !hasDashboardSession(c, session)) {
      return c.json({ error: 'Phones can only be managed in the local ContextSpace window.' }, 403);
    }
    await next();
  };
  const answer = async (c: Context, state: () => PhoneAccessShown | Promise<PhoneAccessShown>) => {
    try {
      return c.json(await state());
    } catch (error) {
      return c.json({ error: error instanceof Error ? error.message : String(error) }, 409);
    }
  };
  const read = async <T>(c: Context, schema: z.ZodType<T>): Promise<T | null> => {
    const parsed = schema.safeParse(await c.req.json().catch(() => null));
    return parsed.success ? parsed.data : null;
  };

  app.use('/api/phones', requireDashboard);
  app.use('/api/phones/*', requireDashboard);
  app.get('/api/phones', (c) => answer(c, () => access.state()));
  app.post('/api/phones', async (c) => {
    const input = await read(c, turnInput);
    return input ? answer(c, () => access.turn(input.on)) : c.json({ error: 'Say whether phones may connect.' }, 400);
  });
  /** The person uses this window now, so their phone is not rung for what they can see here. */
  app.post('/api/phones/here', (c) => {
    here();
    return c.json({ ringing: access.ringing().length > 0 });
  });
  app.post('/api/phones/away', async (c) => {
    const input = await read(c, turnInput);
    return input ? answer(c, () => access.turnAway(input.on)) : c.json({ error: 'Say whether phones may connect from away.' }, 400);
  });
  app.post('/api/phones/pairing', async (c) => {
    const input = await read(c, pairingInput);
    return input ? answer(c, () => access.startPairing(input.workspaces, input.approves)) : c.json({ error: 'Choose at least one workspace.' }, 400);
  });
  app.post('/api/phones/pairing/accept', async (c) => {
    const input = await read(c, acceptInput);
    return input ? answer(c, () => access.accept(input.checkNumber)) : c.json({ error: 'Send the number that both screens show.' }, 400);
  });
  app.delete('/api/phones/pairing', (c) => answer(c, () => access.cancelPairing()));
  app.put('/api/phones/:id', async (c) => {
    const input = await read(c, phoneInput);
    const id = c.req.param('id');
    return input ? answer(c, () => ('approves' in input ? access.setApproves(id, input.approves) : access.setWorkspaces(id, input.workspaces))) : c.json({ error: 'Choose at least one workspace.' }, 400);
  });
  /** One more workspace, from inside that workspace. */
  app.post('/api/phones/:id/workspaces', async (c) => {
    const input = await read(c, workspaceInput);
    return input ? answer(c, () => access.addWorkspace(c.req.param('id'), input.workspace)) : c.json({ error: 'Choose a workspace.' }, 400);
  });
  app.delete('/api/phones/:id', (c) => answer(c, () => access.remove(c.req.param('id'))));
}
