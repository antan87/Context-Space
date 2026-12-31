import * as path from 'node:path';
import type { Hono, MiddlewareHandler } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { streamSSE } from 'hono/streaming';
import { ArchivedWorkspaceError, assertWorkspaceActive } from '../core/workspace/archive-guard.js';
import { loadConfig } from '../core/workspace/config.js';
import { isDashboardHelper } from '../core/dashboard/helper.js';
import { loadWorkspaceManifest } from '../core/workspace/workspace.js';
import { containedTerminalCwd, dashboardSessionAccess, hasDashboardSession, trustedDashboardRequest } from '../terminal/routes.js';
import { ConversationError, Conversations, ModelChangeError, type ConversationResume } from '../agent/conversations.js';
import { ConversationFileError, readConversationFile, saveConversationFileAsync } from '../agent/conversation-files.js';
import { applyChanges, CHAT_CHANGES, changesBetween } from '../agent/conversation-changes.js';
import { isUnusedConversation, MAX_CHAT_FILES, MAX_CHAT_FILE_BYTES, type ConversationFile, type ConversationSnapshot } from '../agent/conversation-types.js';
import { CHAT_HARNESSES, isConversationAgent, type ConversationAgent } from '../agent/acp/catalogue.js';
import type { WorkSummary } from '../agent/conversation-summary.js';
import { cacheChatAgents } from '../agent/acp/installation.js';
import { isValidSessionId } from '../harnesses/session.js';
import { canOpenCodexSessionInWorkspace, canTransferClaudeSessionInWorkspace, findSessions } from '../core/sessions/session-finder.js';
import type { SessionSource } from '../harnesses/registry.js';
import { upgradeWorkspaceToRunningVersion } from '../workspaces/refresh.js';

/** Finds a past main session of this workspace for the agent, with the folder it was recorded in. */
export type FindResumableSession = (root: string, agent: ConversationAgent, sessionId: string) => Promise<{ cwd: string } | null>;

/** The same proof of ownership the terminal's resume asks for: the harness's own check, a recorded folder inside the workspace, a main thread. */
const findListedSession: FindResumableSession = async (root, agent, sessionId) => {
  const manifest = await loadWorkspaceManifest(root);
  const repos = (await Promise.all((manifest?.repos ?? [])
    .map((repo) => containedTerminalCwd(root, path.basename(repo)).catch(() => null)))).filter((repo): repo is string => !!repo);
  const checker = agent === 'codex' ? canOpenCodexSessionInWorkspace : agent === 'claude' ? canTransferClaudeSessionInWorkspace : null;
  if (checker && !await checker(root, repos, sessionId)) return null;
  const listed = await findSessions(root, repos, agent as SessionSource);
  const session = listed.find((candidate) => candidate.id === sessionId && candidate.assistant === agent);
  if (!session?.recordedCwd || session.threadKind === 'subagent') return null;
  const cwd = await containedTerminalCwd(root, session.recordedCwd).catch(() => null);
  return cwd ? { cwd } : null;
};

/**
 * An agent reads its instructions and tools once, when it starts. So a workspace an older version wrote is brought up to this
 * one first, as for a terminal. That can take a while, and the workspace may have been archived meanwhile.
 */
export async function prepareForAgent(root: string): Promise<void> {
  if (isDashboardHelper(root)) return;
  await upgradeWorkspaceToRunningVersion(root);
  assertWorkspaceActive(await loadWorkspaceManifest(root), 'start assistant sessions');
}

const route = '/api/workspace/:id/conversation';
const maxMessageLength = 100_000;

export function registerConversationRoutes(
  app: Hono,
  resolveWorkspace: (id: string) => Promise<string | null>,
  conversations: Conversations,
  access = dashboardSessionAccess,
  listAgents = cacheChatAgents(),
  findSession: FindResumableSession = findListedSession,
  cliWork: () => ReadonlyMap<string, number> = () => new Map(),
  cliPrompts: () => ReadonlyMap<string, number> = () => new Map(),
): void {
  const requireDashboard: MiddlewareHandler = async (c, next) => {
    c.header('Cache-Control', 'no-store');
    if (!trustedDashboardRequest(c) || !hasDashboardSession(c, access)) {
      return c.json({ error: 'Conversation access requires the local ContextSpace window.' }, 403);
    }
    await next();
  };
  app.use(route, requireDashboard);

  app.get('/api/conversations/waiting', requireDashboard, async (c) => {
    const rooms = conversations.waitingRooms();
    const names = new Set([...rooms.keys()].map(cwd => path.basename(cwd)));
    const ids = [...new Set(c.req.queries('workspace') ?? [])].slice(0, 100);
    // Only resolve possible matches. Always check the full workspace path before returning a prompt.
    const found = await Promise.all(ids.filter(id => names.has(path.basename(id))).map(async workspaceId => {
      const cwd = await resolveWorkspace(workspaceId).catch(() => null);
      return cwd ? (rooms.get(cwd) ?? []).map(prompt => ({ workspaceId, ...prompt })) : [];
    }));
    return c.json(found.flat());
  });

  // One answer for a whole list of workspaces, where a request for each would take the browser's few connections.
  app.get('/api/conversations/summaries', requireDashboard, async (c) => {
    const ids = [...new Set(c.req.queries('workspace') ?? [])].slice(0, 100);
    const worked = cliWork();
    const prompted = cliPrompts();
    const found = await Promise.all(ids.map(async (id): Promise<[string, WorkSummary | null]> => {
      // One workspace or saved chat that cannot be read says nothing about the others.
      try {
        const cwd = await resolveWorkspace(id);
        if (!cwd) return [id, null];
        const cliAt = worked.get(cwd);
        const chat = conversations.summary(cwd);
        const saidAt = Math.max(chat?.saidAt ?? 0, prompted.get(cwd) ?? 0);
        return [id, cliAt || saidAt ? { ...chat, ...(cliAt ? { cliAt } : {}), ...(saidAt ? { saidAt } : {}) } : chat];
      } catch {
        return [id, null];
      }
    }));
    return c.json(Object.fromEntries(found.filter(([, summary]) => summary)));
  });

  app.get(`${route}/agents`, requireDashboard, async (c) => {
    const cwd = await resolveWorkspace(c.req.param('id'));
    if (!cwd) return c.json({ error: 'Workspace unavailable.' }, 404);
    try {
      const all = await listAgents(c.req.query('refresh') === '1');
      const items = isDashboardHelper(cwd) ? all.filter((item) => isConversationAgent(item.id) && CHAT_HARNESSES[item.id].mcp?.onlyServerMeta) : all;
      const installed = new Set(items.filter(item => item.installed).map(item => item.id));
      const last = conversations.lastAgent(cwd, installed);
      const first = last ?? (await loadConfig({ quiet: true })).defaultAssistant;
      return c.json(items.map((item) => {
        if (!isConversationAgent(item.id)) return item;
        const known = conversations.getKnownAgentConfig(item.id);
        const preferred = conversations.preferredAgentConfig(item.id);
        return {
          ...item,
          ...known,
          ...(item.installed && item.id === first && { suggested: last ? 'last' : 'default' }),
          ...((preferred.model || preferred.effort) && { preferred }),
        };
      }));
    } catch {
      return c.json({ error: 'Could not check which agents are installed. Try again.' }, 503);
    }
  });

  // Opening the join form may start a temporary process. Listing agents never does.
  app.post(`${route}/agent-options/:agent`, requireDashboard, async (c) => {
    const agent = c.req.param('agent');
    if (!isConversationAgent(agent)) return c.json({ error: 'Unknown agent.' }, 400);
    const cwd = await resolveWorkspace(c.req.param('id'));
    if (!cwd) return c.json({ error: 'Workspace unavailable.' }, 404);
    try {
      assertWorkspaceActive(await loadWorkspaceManifest(cwd), 'check agent options');
      const known = conversations.getKnownAgentConfig(agent);
      const config = known?.model?.options.length && c.req.query('refresh') !== '1'
        ? known : await conversations.probeAgentConfig(agent);
      return c.json({ ...config, preferred: conversations.preferredAgentConfig(agent) });
    } catch (error) {
      if (error instanceof ArchivedWorkspaceError) return c.json({ error: error.message }, 409);
      return c.json({ error: 'Could not load agent options.' }, 503);
    }
  });

  app.get(route, async (c) => {
    const cwd = await resolveWorkspace(c.req.param('id'));
    if (!cwd) return c.json({ error: 'Workspace unavailable.' }, 404);

    // The one the workspace shows, unless the reader asks for another.
    const followed = c.req.query('conversation');
    const initial = conversations.get(cwd, followed);
    // A page that asks for changes gets the whole chat first and then only what is new in it. Any other reader, such as
    // a page from before an update, gets the whole chat every time.
    const changesOnly = c.req.header('Accept')?.includes(CHAT_CHANGES) ?? false;
    let sent: ConversationSnapshot | null = null;
    const nextMessage = (now: ConversationSnapshot | null): string | null => {
      if (!changesOnly) return JSON.stringify(now);
      // The live chat is edited in place, so what was sent is kept as the page has it: read back from the same text.
      if (!now || sent?.id !== now.id) {
        const whole = JSON.stringify(now);
        sent = JSON.parse(whole) as ConversationSnapshot | null;
        return whole;
      }
      const changes = changesBetween(sent, now);
      if (!changes.length) return null;
      const message = JSON.stringify(changes);
      sent = applyChanges(sent, JSON.parse(message) as typeof changes);
      return message;
    };
    return streamSSE(c, async (stream) => {
      let dirty = true;
      let snapshot = initial;
      let wake: (() => void) | undefined;
      const unsubscribe = conversations.subscribe(cwd, () => {
        dirty = true;
        snapshot = conversations.get(cwd, followed);
        wake?.();
      }, followed);
      stream.onAbort(() => wake?.());
      // Coalesce bursts of token updates. Reconnects always start with a complete snapshot.
      try {
        while (!stream.aborted) {
          if (dirty) {
            dirty = false;
            const data = nextMessage(snapshot);
            if (data) await stream.writeSSE({ data });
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

  app.get(`${route}/summary`, requireDashboard, async (c) => {
    const cwd = await resolveWorkspace(c.req.param('id'));
    return cwd ? c.json(conversations.summary(cwd)) : c.json({ error: 'Workspace unavailable.' }, 404);
  });

  app.get(`${route}/list`, requireDashboard, async (c) => {
    const cwd = await resolveWorkspace(c.req.param('id'));
    return cwd ? c.json(conversations.list(cwd)) : c.json({ error: 'Workspace unavailable.' }, 404);
  });

  app.get(`${route}/agent-messages`, requireDashboard, async (c) => {
    const cwd = await resolveWorkspace(c.req.param('id'));
    return cwd ? c.json(conversations.agentMessages(cwd)) : c.json({ error: 'Workspace unavailable.' }, 404);
  });

  app.get(`${route}/steps/:entryId/output`, requireDashboard, async (c) => {
    const cwd = await resolveWorkspace(c.req.param('id'));
    const output = cwd ? conversations.stepOutput(cwd, c.req.param('entryId')) : null;
    return output ? c.json(output) : c.json({ error: 'This output is no longer kept.' }, 404);
  });

  app.post(`${route}/files`, requireDashboard, bodyLimit({
    maxSize: MAX_CHAT_FILE_BYTES,
    onError: (c) => c.json({ error: `Files can be up to ${MAX_CHAT_FILE_BYTES / 1024 / 1024} MB.` }, 413),
  }), async (c) => {
    const cwd = await resolveWorkspace(c.req.param('id'));
    if (!cwd) return c.json({ error: 'Workspace unavailable.' }, 404);
    try {
      assertWorkspaceActive(await loadWorkspaceManifest(cwd), 'attach files');
      const bytes = new Uint8Array(await c.req.arrayBuffer());
      const currentCwd = await resolveWorkspace(c.req.param('id'));
      if (!currentCwd) return c.json({ error: 'Workspace unavailable.' }, 404);
      assertWorkspaceActive(await loadWorkspaceManifest(currentCwd), 'attach files');
      return c.json(await saveConversationFileAsync(currentCwd, c.req.query('name') ?? '', bytes), 201);
    } catch (error) {
      if (error instanceof ArchivedWorkspaceError) return c.json({ error: error.message }, 409);
      if (error instanceof ConversationFileError) return c.json({ error: error.message }, 400);
      return c.json({ error: 'The file could not be saved.' }, 500);
    }
  });

  // An <img> or a download link cannot send the session header, so this read is open to the app's own pages like the
  // documents are: the server refuses other sites, and the address holds the hash of the file's own bytes.
  app.get(`${route}/files/:fileId/:name`, async (c) => {
    const cwd = await resolveWorkspace(c.req.param('id'));
    const read = cwd ? await readConversationFile(cwd, c.req.param('fileId'), c.req.param('name')).catch(() => null) : null;
    if (!read) return c.json({ error: 'File not found.' }, 404);
    const { bytes, file } = read;
    c.header('Content-Type', file.picture ?? 'application/octet-stream');
    c.header('Content-Length', String(file.size));
    c.header('Content-Disposition', `${file.picture ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(file.name).replace(/'/g, '%27')}`);
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('Content-Security-Policy', "sandbox; default-src 'none'");
    c.header('Cache-Control', 'private, max-age=3600');
    return c.body(new Uint8Array(bytes));
  });

  app.post(route, bodyLimit({ maxSize: 650_000 }), async (c) => {
    const body = await c.req.json<Record<string, unknown>>().catch(() => null);
    const cwd = await resolveWorkspace(c.req.param('id'));
    if (body?.action === 'stop' && typeof body.id === 'string') {
      if (body.participantId !== undefined && (typeof body.participantId !== 'string' || !body.participantId.trim())) {
        return c.json({ error: 'Invalid participant ID.' }, 400);
      }
      if (cwd && typeof body.turnId === 'string') {
        const participantId = typeof body.participantId === 'string' ? body.participantId : undefined;
        await conversations.stopTurn(cwd, body.id, body.turnId, participantId);
      }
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
        const { model, effort } = body;
        if (model !== undefined && (typeof model !== 'string' || !model.trim())) {
          return c.json({ error: 'Invalid model.' }, 400);
        }
        if (effort !== undefined && (typeof effort !== 'string' || !effort.trim())) {
          return c.json({ error: 'Invalid effort.' }, 400);
        }
        if (body.firstMessage !== undefined && (typeof body.firstMessage !== 'string' || body.firstMessage.length > maxMessageLength)) {
          return c.json({ error: 'Invalid first message.' }, 400);
        }
        const firstMessage = body.firstMessage;
        let resume: ConversationResume | undefined;
        if (body.resume !== undefined) {
          const sessionId = (body.resume as { sessionId?: unknown } | null)?.sessionId;
          if (!isValidSessionId(sessionId)) return c.json({ error: 'Invalid session ID.' }, 400);
          const found = await findSession(cwd, body.agent, sessionId);
          if (!found) return c.json({ error: 'This session is not one of this workspace\'s sessions for that agent.' }, 400);
          resume = { sessionId, cwd: found.cwd };
        }
        await prepareForAgent(cwd);
        const agent = body.agent;
        const previousId = body.id;
        // Read right before the start, serialized against queued room writes so another window's start/show cannot race.
        const result = await conversations.withSerializedRecords(cwd, () => {
          const before = conversations.get(cwd);
          const id = conversations.start(cwd, agent, previousId, resume, resume ? undefined : { model, effort, firstMessage });
          return { id, ...(before && isUnusedConversation(before) ? { replacedId: before.id } : {}) };
        });
        return c.json(result, 202);
      }
      if (typeof body?.id !== 'string') return c.json({ error: 'Choose a conversation.' }, 400);
      if (body.action === 'show') {
        const showId = body.id;
        await conversations.withSerializedRecords(cwd, () => {
          conversations.show(cwd, showId);
        });
        return c.json({});
      }
      const validRole = (value: unknown): value is 'ordinary' | 'builder' | 'reviewer' | 'architect' =>
        value === 'ordinary' || value === 'builder' || value === 'reviewer' || value === 'architect';
      const validContextScope = (value: unknown): value is 'short' | 'all' | 'fresh' =>
        value === 'short' || value === 'all' || value === 'fresh';
      const validTalkMode = (value: unknown): value is 'auto' | 'ask' | 'off' =>
        value === 'auto' || value === 'ask' || value === 'off';
      const validTurnMode = (value: unknown): value is 'turns' | 'parallel' =>
        value === 'turns' || value === 'parallel';
      const validTargetIds = (value: unknown): string[] | undefined => {
        if (!Array.isArray(value) || value.length === 0 || value.some((item) => typeof item !== 'string' || !item.trim())) return undefined;
        return value;
      };
      const wantedFiles: unknown = body.files ?? [];
      const validFiles = Array.isArray(wantedFiles) && wantedFiles.length <= MAX_CHAT_FILES
        && wantedFiles.every((file) => typeof file?.id === 'string' && typeof file.name === 'string');
      if (!validFiles) return c.json({ error: `Attach up to ${MAX_CHAT_FILES} files to a message.` }, 400);
      const files = (wantedFiles as Pick<ConversationFile, 'id' | 'name'>[]).map(({ id, name }) => ({ id, name }));
      const validMessage = typeof body.text === 'string' && body.text.length <= maxMessageLength
        && (body.text.trim() !== '' || wantedFiles.length > 0);
      const validOptionalParticipantId = (value: unknown): boolean =>
        value === undefined || (typeof value === 'string' && value.trim() !== '');
      if (body.action === 'join') {
        if (!isConversationAgent(body.agent)) {
          return c.json({ error: 'Invalid conversation agent.' }, 400);
        }
        if (body.role !== undefined && !validRole(body.role)) {
          return c.json({ error: 'Invalid participant role.' }, 400);
        }
        if (body.contextScope !== undefined && !validContextScope(body.contextScope)) {
          return c.json({ error: 'Invalid context scope.' }, 400);
        }
        if (body.model !== undefined && (typeof body.model !== 'string' || !body.model.trim())) {
          return c.json({ error: 'Invalid model.' }, 400);
        }
        if (body.effort !== undefined && (typeof body.effort !== 'string' || !body.effort.trim())) {
          return c.json({ error: 'Invalid effort.' }, 400);
        }
        if (body.alias !== undefined && (typeof body.alias !== 'string' || !body.alias.trim())) {
          return c.json({ error: 'Invalid alias.' }, 400);
        }
        if (body.firstMessage !== undefined && (typeof body.firstMessage !== 'string' || body.firstMessage.length > maxMessageLength)) {
          return c.json({ error: 'Invalid first message.' }, 400);
        }
        if (body.reconnectParticipantId !== undefined && (typeof body.reconnectParticipantId !== 'string' || !body.reconnectParticipantId.trim())) {
          return c.json({ error: 'Invalid reconnect participant ID.' }, 400);
        }
        if (body.canEdit !== undefined && typeof body.canEdit !== 'boolean') {
          return c.json({ error: 'canEdit must be a boolean.' }, 400);
        }
        let resume: ConversationResume | undefined;
        if (body.resume !== undefined) {
          const sessionId = (body.resume as { sessionId?: unknown } | null)?.sessionId;
          if (!isValidSessionId(sessionId)) return c.json({ error: 'Invalid session ID.' }, 400);
          const found = await findSession(cwd, body.agent, sessionId);
          if (!found) return c.json({ error: 'This session is not one of this workspace\'s sessions for that agent.' }, 400);
          resume = { sessionId, cwd: found.cwd };
        }
        await prepareForAgent(cwd);
        const participantId = conversations.joinParticipant(cwd, body.id, {
          agent: body.agent,
          ...(body.model !== undefined ? { model: body.model } : {}),
          ...(body.effort !== undefined ? { effort: body.effort } : {}),
          ...(body.role !== undefined ? { role: body.role } : {}),
          ...(body.contextScope !== undefined ? { contextScope: body.contextScope } : {}),
          ...(body.alias !== undefined ? { alias: body.alias } : {}),
          ...(body.firstMessage !== undefined ? { firstMessage: body.firstMessage } : {}),
          ...(body.canEdit !== undefined ? { canEdit: body.canEdit } : {}),
          ...(body.reconnectParticipantId !== undefined ? { reconnectParticipantId: body.reconnectParticipantId } : {}),
          ...(resume ? { resume } : {}),
        });
        return c.json({ participantId }, 202);
      }
      if (body.action === 'remove') {
        if (typeof body.participantId !== 'string' || !body.participantId.trim()) {
          return c.json({ error: 'Invalid participant ID.' }, 400);
        }
        await conversations.removeParticipant(cwd, body.id, body.participantId);
        return c.json({});
      }
      if (body.action === 'focus') {
        if (typeof body.participantId !== 'string' || !body.participantId.trim()) {
          return c.json({ error: 'Invalid participant ID.' }, 400);
        }
        conversations.focusParticipant(cwd, body.id, body.participantId);
        return c.json({});
      }
      if (body.action === 'role') {
        if (typeof body.participantId !== 'string' || !body.participantId.trim() || !validRole(body.role)) {
          return c.json({ error: 'Invalid participant ID or role.' }, 400);
        }
        conversations.setParticipantRole(cwd, body.id, body.participantId, body.role);
        return c.json({});
      }
      if (body.action === 'room-settings') {
        if (body.agentTalkMode !== undefined && !validTalkMode(body.agentTalkMode)) {
          return c.json({ error: 'Invalid agent talk mode.' }, 400);
        }
        if (body.turnMode !== undefined && !validTurnMode(body.turnMode)) {
          return c.json({ error: 'Invalid turn mode.' }, 400);
        }
        if (body.backupParticipantId !== undefined && body.backupParticipantId !== null
          && (typeof body.backupParticipantId !== 'string' || !body.backupParticipantId.trim())) {
          return c.json({ error: 'Invalid backup agent.' }, 400);
        }
        conversations.setRoomSettings(cwd, body.id, {
          ...(body.agentTalkMode !== undefined ? { agentTalkMode: body.agentTalkMode } : {}),
          ...(body.turnMode !== undefined ? { turnMode: body.turnMode } : {}),
          ...(body.backupParticipantId !== undefined ? { backupParticipantId: body.backupParticipantId } : {}),
        });
        return c.json({});
      }
      if (body.action === 'turn-order') {
        const participantIds = validTargetIds(body.participantIds);
        if (!participantIds) {
          return c.json({ error: 'Invalid turn order participants.' }, 400);
        }
        conversations.setTurnOrder(cwd, body.id, participantIds);
        return c.json({});
      }
      if (body.action === 'switch-turn') {
        if (typeof body.participantId !== 'string' || !body.participantId.trim()) {
          return c.json({ error: 'Invalid participant ID.' }, 400);
        }
        if (typeof body.expectedSequenceId !== 'string' || !body.expectedSequenceId.trim()) {
          return c.json({ error: 'Missing expected sequence ID.' }, 400);
        }
        if (
          body.expectedActiveParticipantId !== null
          && (typeof body.expectedActiveParticipantId !== 'string' || !body.expectedActiveParticipantId.trim())
        ) {
          return c.json({ error: 'Invalid expected active participant ID.' }, 400);
        }
        if (
          body.expectedActiveTurnId !== null
          && (typeof body.expectedActiveTurnId !== 'string' || !body.expectedActiveTurnId.trim())
        ) {
          return c.json({ error: 'Invalid expected active turn ID.' }, 400);
        }
        await conversations.switchSequenceTurn(cwd, body.id, body.participantId, {
          sequenceId: body.expectedSequenceId,
          activeParticipantId: body.expectedActiveParticipantId,
          activeTurnId: body.expectedActiveTurnId,
        });
        return c.json({});
      }
      if (body.action === 'send' && validMessage && typeof body.text === 'string') {
        if (body.targetParticipantIds !== undefined && !validTargetIds(body.targetParticipantIds)) {
          return c.json({ error: 'Invalid target participants.' }, 400);
        }
        if (body.turnMode !== undefined && !validTurnMode(body.turnMode)) {
          return c.json({ error: 'Invalid turn mode.' }, 400);
        }
        const targetParticipantIds = body.targetParticipantIds !== undefined ? validTargetIds(body.targetParticipantIds) : undefined;
        const turnMode = validTurnMode(body.turnMode) ? body.turnMode : undefined;
        conversations.send(cwd, body.id, body.text, (targetParticipantIds || turnMode || files.length)
          ? { ...(targetParticipantIds ? { targetParticipantIds } : {}), ...(turnMode ? { turnMode } : {}), ...(files.length ? { files } : {}) }
          : undefined);
        return c.json({}, 202);
      }
      if (body.action === 'limit-resume' && typeof body.participantId === 'string' && (body.then === 'continue' || body.then === 'notify')) {
        conversations.planLimitResume(cwd, body.id, body.participantId, body.then);
        return c.json({});
      }
      if (body.action === 'limit-handover' && typeof body.participantId === 'string' && typeof body.toParticipantId === 'string') {
        await conversations.handOverAfterLimit(cwd, body.id, body.participantId, body.toParticipantId);
        return c.json({}, 202);
      }
      if (body.action === 'limit-resume-cancel') {
        conversations.cancelLimitResume(cwd, body.id);
        return c.json({});
      }
      if (body.action === 'limit-resume-now') {
        await conversations.continueAfterLimit(cwd, body.id);
        return c.json({}, 202);
      }
      if (typeof body.action === 'string' && body.action.startsWith('queue')) {
        const queuedId = body.queuedId;
        const validId = typeof queuedId === 'string' && /^[\w-]{1,64}$/.test(queuedId);
        if (body.action === 'queue' && validId && validMessage && typeof body.text === 'string') {
          if (body.targetParticipantIds !== undefined && !validTargetIds(body.targetParticipantIds)) {
            return c.json({ error: 'Invalid target participants.' }, 400);
          }
          if (body.turnMode !== undefined && !validTurnMode(body.turnMode)) {
            return c.json({ error: 'Invalid turn mode.' }, 400);
          }
          const targetParticipantIds = body.targetParticipantIds !== undefined ? validTargetIds(body.targetParticipantIds) : undefined;
          const turnMode = validTurnMode(body.turnMode) ? body.turnMode : undefined;
            conversations.enqueue(cwd, body.id, queuedId, body.text, (targetParticipantIds || turnMode || files.length)
            ? { ...(targetParticipantIds ? { targetParticipantIds } : {}), ...(turnMode ? { turnMode } : {}), ...(files.length ? { files } : {}) }
            : undefined, body.afterReset === true);
          return c.json({}, 202);
        }
        // A queued message with files may lose its words; the conversation refuses one left with neither.
        if (body.action === 'queue-edit' && validId && typeof body.text === 'string' && body.text.length <= maxMessageLength) {
          conversations.editQueued(cwd, body.id, queuedId, body.text);
          return c.json({});
        }
        if (body.action === 'queue-remove' && validId) {
          conversations.removeQueued(cwd, body.id, queuedId);
          return c.json({});
        }
        if (body.action === 'queue-hold' && (validId || queuedId === null)) {
          conversations.holdQueue(cwd, body.id, queuedId);
          return c.json({});
        }
        if (body.action === 'queue-resume') {
          conversations.resumeQueue(cwd, body.id);
          return c.json({});
        }
        if (body.action === 'queue-now' && validId) {
          await conversations.sendQueuedNow(cwd, body.id, queuedId);
          return c.json({}, 202);
        }
        return c.json({ error: 'Invalid queued message.' }, 400);
      }
      if (body.action === 'permission' && typeof body.requestId === 'string'
        && (body.decision === 'allow' || body.decision === 'deny')) {
        if (body.letEdit !== undefined && typeof body.letEdit !== 'boolean') {
          return c.json({ error: 'letEdit must be a boolean.' }, 400);
        }
        conversations.answerPermission(cwd, body.id, body.requestId, body.decision, body.letEdit === true);
        return c.json({});
      }
      if (body.action === 'answer' && typeof body.requestId === 'string'
        && (body.decision === 'accept' || body.decision === 'decline')) {
        conversations.answerQuestion(cwd, body.id, body.requestId, body.decision, body.content);
        return c.json({});
      }
      if (body.action === 'sign-in' && typeof body.requestId === 'string'
        && (body.decision === 'accept' || body.decision === 'decline')) {
        conversations.answerSignIn(cwd, body.id, body.requestId, body.decision);
        return c.json({});
      }
      if (body.action === 'model' && typeof body.value === 'string') {
        if (!validOptionalParticipantId(body.participantId)) return c.json({ error: 'Invalid participant ID.' }, 400);
        const participantId = typeof body.participantId === 'string' ? body.participantId : undefined;
        await conversations.changeModel(cwd, body.id, body.value, participantId);
        return c.json({});
      }
      if (body.action === 'effort' && typeof body.value === 'string') {
        if (!validOptionalParticipantId(body.participantId)) return c.json({ error: 'Invalid participant ID.' }, 400);
        const participantId = typeof body.participantId === 'string' ? body.participantId : undefined;
        await conversations.changeEffort(cwd, body.id, body.value, participantId);
        return c.json({});
      }
      if (body.action === 'mode' && typeof body.value === 'string') {
        if (!validOptionalParticipantId(body.participantId)) return c.json({ error: 'Invalid participant ID.' }, 400);
        const participantId = typeof body.participantId === 'string' ? body.participantId : undefined;
        await conversations.changeMode(cwd, body.id, body.value, participantId);
        return c.json({});
      }
      if (body.action === 'hop-decision') {
        if (typeof body.hopId !== 'string' || !body.hopId.trim() || (body.decision !== 'allow' && body.decision !== 'deny')) {
          return c.json({ error: 'Invalid hop decision.' }, 400);
        }
        conversations.answerAgentHop(cwd, body.id, body.hopId, body.decision);
        return c.json({});
      }
      if (body.action === 'continue-agent-talk') {
        if (body.extraHops !== undefined && (typeof body.extraHops !== 'number' || !Number.isInteger(body.extraHops) || body.extraHops < 1 || body.extraHops > 10)) {
          return c.json({ error: 'extraHops must be an integer between 1 and 10.' }, 400);
        }
        conversations.continueAgentTalk(cwd, body.id, body.extraHops);
        return c.json({});
      }
      return c.json({ error: 'Invalid conversation action.' }, 400);
    } catch (error) {
      if (error instanceof ArchivedWorkspaceError) return c.json({ error: error.message }, 409);
      if (error instanceof ConversationFileError) return c.json({ error: error.message }, 409);
      if (error instanceof ModelChangeError) return c.json({ error: error.message, reported: true }, error.status);
      if (error instanceof ConversationError) {
        return c.json({ error: error.message, ...(error.field ? { field: error.field } : {}) }, error.status);
      }
      return c.json({ error: error instanceof Error ? error.message : String(error) }, 502);
    }
  });

  // Internal loopback broker routes authenticated strictly by ephemeral participant bearer tokens.
  const extractBearerToken = (header: string | undefined): string | null => {
    if (!header || !header.startsWith('Bearer ')) return null;
    const token = header.slice('Bearer '.length).trim();
    return token ? token : null;
  };
  const internalBase = '/api/internal/conversation-room';

  app.get(`${internalBase}/agents`, (c) => {
    c.header('Cache-Control', 'no-store');
    const token = extractBearerToken(c.req.header('authorization'));
    if (!token) return c.json({ error: 'Missing room bearer token.' }, 401);
    try {
      return c.json(conversations.listRoomAgentsForToken(token));
    } catch (error) {
      if (error instanceof ConversationError) return c.json({ error: error.message }, error.status);
      return c.json({ error: error instanceof Error ? error.message : String(error) }, 502);
    }
  });

  app.post(`${internalBase}/message`, bodyLimit({ maxSize: 650_000 }), async (c) => {
    c.header('Cache-Control', 'no-store');
    const token = extractBearerToken(c.req.header('authorization'));
    if (!token) return c.json({ error: 'Missing room bearer token.' }, 401);
    const body = await c.req.json<Record<string, unknown>>().catch(() => null);
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return c.json({ error: 'Invalid JSON request body.' }, 400);
    }
    const { to, message, messageId } = body as Record<string, unknown>;
    if (typeof to !== 'string' || typeof message !== 'string' || typeof messageId !== 'string') {
      return c.json({ error: 'to, message, and messageId are required strings.' }, 400);
    }
    try {
      const result = conversations.dispatchAgentMessageForToken(token, {
        to,
        message,
        messageId,
      });
      return c.json(result, result.status === 'queued' ? 202 : 200);
    } catch (error) {
      if (error instanceof ConversationError) return c.json({ error: error.message }, error.status);
      return c.json({ error: error instanceof Error ? error.message : String(error) }, 502);
    }
  });
}
