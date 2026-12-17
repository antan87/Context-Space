import type { Hono, MiddlewareHandler } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { streamSSE } from 'hono/streaming';
import { ArchivedWorkspaceError, assertWorkspaceActive } from '../core/archive-guard.js';
import { loadWorkspaceManifest } from '../core/workspace.js';
import { dashboardSessionAccess, hasDashboardSession, trustedDashboardRequest } from '../terminal/routes.js';
import { ConversationError, Conversations, ModelChangeError, type ConversationResume } from '../agent/conversations.js';
import { isConversationAgent, type ConversationAgent } from '../agent/acp/catalogue.js';
import { cacheChatAgents } from '../agent/acp/installation.js';
import { isValidSessionId } from '../agent/session.js';
import { findSessions } from '../utils/session-finder.js';
import type { SessionSource } from '../harnesses/registry.js';

/** Finds a past session among the ones this workspace lists for the agent, with the folder it was recorded in. */
export type FindResumableSession = (cwd: string, repos: string[], agent: ConversationAgent, sessionId: string) => Promise<{ cwd: string } | null>;

const findListedSession: FindResumableSession = async (cwd, repos, agent, sessionId) => {
  const listed = await findSessions(cwd, repos, agent as SessionSource);
  const session = listed.find((candidate) => candidate.id === sessionId && candidate.assistant === agent);
  return session ? { cwd: session.recordedCwd ?? session.workspacePath } : null;
};

const route = '/api/workspace/:id/conversation';
const maxMessageLength = 100_000;

export function registerConversationRoutes(
  app: Hono,
  resolveWorkspace: (id: string) => Promise<string | null>,
  conversations: Conversations,
  access = dashboardSessionAccess,
  listAgents = cacheChatAgents(),
  findSession: FindResumableSession = findListedSession,
): void {
  const requireDashboard: MiddlewareHandler = async (c, next) => {
    c.header('Cache-Control', 'no-store');
    if (!trustedDashboardRequest(c) || !hasDashboardSession(c, access)) {
      return c.json({ error: 'Conversation access requires the local ContextSpace window.' }, 403);
    }
    await next();
  };
  app.use(route, requireDashboard);

  app.get(`${route}/agents`, requireDashboard, async (c) => {
    if (!await resolveWorkspace(c.req.param('id'))) {
      return c.json({ error: 'Workspace unavailable.' }, 404);
    }
    try {
      return c.json(await listAgents(c.req.query('refresh') === '1'));
    } catch {
      return c.json({ error: 'Could not check which agents are installed. Try again.' }, 503);
    }
  });

  app.get(route, async (c) => {
    const cwd = await resolveWorkspace(c.req.param('id'));
    if (!cwd) return c.json({ error: 'Workspace unavailable.' }, 404);

    const initial = conversations.get(cwd);
    return streamSSE(c, async (stream) => {
      let dirty = true;
      let snapshot = initial;
      let wake: (() => void) | undefined;
      const unsubscribe = conversations.subscribe(cwd, () => {
        dirty = true;
        snapshot = conversations.get(cwd);
        wake?.();
      });
      stream.onAbort(() => wake?.());
      // Coalesce bursts of token updates. Reconnects always start with a complete snapshot.
      try {
        while (!stream.aborted) {
          if (dirty) {
            dirty = false;
            await stream.writeSSE({ data: JSON.stringify(snapshot) });
            await stream.sleep(40);
          } else {
            await new Promise<void>((resolve) => {
              const timeout = setTimeout(() => {
                wake = undefined;
                resolve();
              }, 15_000);
              wake = () => {
                clearTimeout(timeout);
                wake = undefined;
                resolve();
              };
            });
            if (!dirty && !stream.aborted) await stream.write(': keep-alive\n\n');
          }
        }
      } finally {
        unsubscribe();
      }
    });
  });

  app.post(route, bodyLimit({ maxSize: 650_000 }), async (c) => {
    const body = await c.req.json().catch(() => null);
    const cwd = await resolveWorkspace(c.req.param('id'));
    if (body?.action === 'stop' && typeof body.id === 'string') {
      if (cwd && typeof body.turnId === 'string') await conversations.stopTurn(cwd, body.id, body.turnId);
      return c.json({});
    }
    if (!cwd) return c.json({ error: 'Workspace unavailable.' }, 404);
    try {
      const manifest = await loadWorkspaceManifest(cwd);
      assertWorkspaceActive(manifest, 'start assistant sessions');
      if (body?.action === 'start') {
        if (!isConversationAgent(body.agent) || (body.id !== null && typeof body.id !== 'string')) {
          return c.json({ error: 'Invalid conversation agent or conversation ID.' }, 400);
        }
        let resume: ConversationResume | undefined;
        if (body.resume !== undefined) {
          const sessionId: unknown = body.resume?.sessionId;
          if (!isValidSessionId(sessionId)) return c.json({ error: 'Invalid session ID.' }, 400);
          const found = await findSession(cwd, manifest?.repos ?? [], body.agent, sessionId);
          if (!found) return c.json({ error: 'This session is not one of this workspace\'s sessions for that agent.' }, 400);
          resume = { sessionId, cwd: found.cwd };
        }
        return c.json({ id: conversations.start(cwd, body.agent, body.id, resume) }, 202);
      }
      if (typeof body?.id !== 'string') return c.json({ error: 'Choose a conversation.' }, 400);
      if (body.action === 'send' && typeof body.text === 'string' && body.text.trim() && body.text.length <= maxMessageLength) {
        conversations.send(cwd, body.id, body.text);
        return c.json({}, 202);
      }
      if (body.action === 'permission' && typeof body.requestId === 'string'
        && (body.decision === 'allow' || body.decision === 'deny')) {
        conversations.answerPermission(cwd, body.id, body.requestId, body.decision);
        return c.json({});
      }
      if (body.action === 'answer' && typeof body.requestId === 'string'
        && (body.decision === 'accept' || body.decision === 'decline')) {
        conversations.answerQuestion(cwd, body.id, body.requestId, body.decision, body.content);
        return c.json({});
      }
      if (body.action === 'model' && typeof body.value === 'string') {
        await conversations.changeModel(cwd, body.id, body.value);
        return c.json({});
      }
      return c.json({ error: 'Invalid conversation action.' }, 400);
    } catch (error) {
      if (error instanceof ArchivedWorkspaceError) return c.json({ error: error.message }, 409);
      if (error instanceof ModelChangeError) return c.json({ error: error.message, reported: true }, error.status);
      if (error instanceof ConversationError) {
        return c.json({ error: error.message, ...(error.field ? { field: error.field } : {}) }, error.status);
      }
      return c.json({ error: error instanceof Error ? error.message : String(error) }, 502);
    }
  });
}
