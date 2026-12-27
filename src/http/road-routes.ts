/**
 * @module http/road-routes
 * The Board's roads for the app: read them, say something is fine or take that back, put it back, say what to be asked about first,
 * or answer it. Only a plan in the workspace database has the history they are made of; for any other the answer says so and the Board
 * shows its cards.
 */

import type { Hono, Context, Handler } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';
import { storeOf } from '../core/database/workspace-db-app.js';
import { answerChange, askFirst, knowSurprises, putBack, roadsForApp, unknowSurprises } from '../core/plan/roads-app.js';
import { PlanDbChangeError } from '../core/plan/plan-db-app.js';
import { ASK_FIRST } from '../core/workspace-db/index.js';
import { planErrorAnswer } from './plan-file-routes.js';

const dbId = z.string().min(1).max(64);
const surpriseId = z.string().min(1).max(120);
const knownRequest = z.object({ dbId, ids: z.array(surpriseId).min(1).max(500) }).strict();
const backRequest = z.object({ dbId, id: surpriseId }).strict();
const answerRequest = z.object({ dbId, id: z.string().min(1).max(64), yes: z.boolean() }).strict();
const askFirstRequest = z.object({ dbId, kinds: z.array(z.enum(ASK_FIRST)).max(ASK_FIRST.length) }).strict();

/** Mounted behind the server's existing local-origin boundary. */
export function registerRoadRoutes(app: Hono, resolveWorkspace: (id: string) => Promise<string | null>) {
  const handle = (action: (root: string, c: Context) => Promise<object>): Handler => async (c) => {
    try {
      const root = await resolveWorkspace(z.string().min(1).parse(c.req.param('id')));
      if (!root) return c.json({ error: 'Workspace not found.' }, 404);
      return c.json(await action(root, c));
    } catch (error) {
      if (error instanceof z.ZodError || error instanceof SyntaxError) return c.json({ error: 'Invalid request.' }, 400);
      const answer = planErrorAnswer(error);
      return c.json(answer.body, answer.status as 400);
    }
  };
  const inDatabase = (root: string) => {
    if (storeOf(root) !== 'database') throw new PlanDbChangeError('This plan has no history to draw roads from.', 409, 'db_changed');
  };
  const small = bodyLimit({ maxSize: 64_000 });

  app.get('/api/workspace/:id/roads', handle(async (root) => (storeOf(root) === 'database' ? { roads: await roadsForApp(root) } : { roads: null })));
  app.post('/api/workspace/:id/roads/known', small, handle(async (root, c) => {
    inDatabase(root);
    return { roads: await knowSurprises(root, knownRequest.parse(await c.req.json())) };
  }));
  app.post('/api/workspace/:id/roads/unknown', small, handle(async (root, c) => {
    inDatabase(root);
    return { roads: await unknowSurprises(root, knownRequest.parse(await c.req.json())) };
  }));
  app.post('/api/workspace/:id/roads/ask-first', small, handle(async (root, c) => {
    inDatabase(root);
    return { roads: await askFirst(root, askFirstRequest.parse(await c.req.json())) };
  }));
  app.post('/api/workspace/:id/roads/answer', small, handle(async (root, c) => {
    inDatabase(root);
    return { roads: await answerChange(root, answerRequest.parse(await c.req.json())) };
  }));
  app.post('/api/workspace/:id/roads/back', small, handle(async (root, c) => {
    inDatabase(root);
    return { roads: await putBack(root, backRequest.parse(await c.req.json())) };
  }));
}
