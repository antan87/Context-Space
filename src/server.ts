/**
 * @module server
 * The local web server behind the app: connects the routes, serves the screens, starts and stops. What a route does is in
 * src/http, one file per area.
 */

import { Hono } from 'hono';
import { serve, upgradeWebSocket } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import type * as http from 'node:http';
import * as fs from 'node:fs/promises';
import { hostname } from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

import { WebSocketServer } from 'ws';

import { AccountUsageReader } from './agent/account-usage.js';
import { cacheChatAgents } from './agent/acp/installation.js';
import { lastQuestion } from './agent/asked-in-words.js';
import { permissionHeading, type ConversationPermission } from './agent/conversation-types.js';
import { Conversations } from './agent/conversations.js';
import { loadConfig, getConfigDir } from './core/workspace/config.js';
import { phonePreviewOf } from './core/workspace/phone-preview.js';
import { listWorkspaces, loadFeatureConfig } from './core/workspace/workspace.js';
import { takeBackGoalReached } from './core/questions/goal-reached.js';
import { workspaceNeeds } from './core/questions/needs-you.js';
import { drainDbWrites } from './core/database/workspace-db-write.js';
import { serverEventBus } from './core/app/event-bus.js';
import { dataRoutes } from './diagnostics/routes.js';
import { PhoneAccess } from './mobile/phone-access.js';
import { Ringer } from './mobile/ringer.js';
import { isRelayAddress } from './mobile/relay-door.js';
import { PhoneChats } from './mobile/chats.js';
import { PhoneTurns } from './mobile/turns.js';
import { PhoneWaits } from './mobile/waits.js';
import { CliWork } from './terminal/cli-work.js';
import { registerTerminalRoutes, terminalManager } from './terminal/routes.js';
import { BRAND_NAME } from './utils/constants.js';
import { getErrorCode } from './utils/errors.js';
import { workroomManager } from './workrooms/manager.js';
import { startScheduler } from './workspaces/scheduler.js';
import { registerBoardRoutes } from './http/board-routes.js';
import { registerChangeRoutes } from './http/change-routes.js';
import { registerCommitNotesRoutes } from './http/commit-notes-routes.js';
import { registerCommitRoutes } from './http/commit-routes.js';
import { registerConfigRoutes } from './http/config-routes.js';
import { DASHBOARD_HELPER_ID, openDashboardHelper } from './core/dashboard/helper.js';
import { registerConversationRoutes } from './http/conversation-routes.js';
import { Boards } from './core/dashboard/boards.js';
import { Dashboards } from './core/dashboard/index.js';
import { scanForRepos } from './core/workspace/scanner.js';
import { registerDashboardRoutes } from './http/dashboard-routes.js';
import { registerDeliveryRoutes } from './http/delivery-routes.js';
import { registerDomainPackRoutes } from './http/domain-pack-routes.js';
import { registerEventRoutes } from './http/event-routes.js';
import { registerGoToFileRoutes } from './http/go-to-file-routes.js';
import { registerGuards } from './http/guards.js';
import { registerIncomingRoutes } from './http/incoming-routes.js';
import { registerKnowledgeRoutes } from './http/knowledge-routes.js';
import { registerLaunchRoutes } from './http/launch-routes.js';
import { registerLifecycleRoutes } from './http/lifecycle-routes.js';
import { registerLineNoteRoutes } from './http/line-note-routes.js';
import { registerMcpRoutes } from './http/mcp-routes.js';
import { registerNeedsYouRoute } from './http/needs-you-routes.js';
import { registerNewsRoutes } from './http/news-routes.js';
import { registerTestTurnRoutes } from './http/test-turn-routes.js';
import { phoneFiles, phoneUsage } from './http/phone-files.js';
import { decideInPlan } from './http/phone-plans.js';
import { phoneOthers, phoneStart } from './http/phone-start.js';
import { registerPhoneRoutes } from './http/phone-routes.js';
import { registerPlanFileRoutes } from './http/plan-file-routes.js';
import { registerRoadRoutes } from './http/road-routes.js';
import { registerPullRequestRoutes } from './http/pull-request-routes.js';
import { registerQuestionsRoutes } from './http/questions-routes.js';
import { registerRepoRoutes } from './http/repo-routes.js';
import { resolveExactWorkspaceById, resolveExactLaunchWorkspace, resolveWorkspacePath, PathAccessError } from './http/request.js';
import { registerResourceRoutes } from './http/resource-routes.js';
import { registerScheduleRoutes } from './http/schedule-routes.js';
import { registerScreenRoutes } from './http/screen-routes.js';
import { registerServiceRoutes } from './http/service-routes.js';
import { registerSessionRoutes } from './http/session-routes.js';
import { registerStreamRoutes } from './http/stream-routes.js';
import { registerUpdateRoutes } from './http/update-routes.js';
import { TokenUsageReader } from './core/sessions/token-usage.js';
import { readGlobalSkills } from './core/skills/global-skills.js';
import { registerUsageRoutes } from './http/usage-routes.js';
import { registerViewRoutes } from './http/view-routes.js';
import { registerWorkGuidanceRoutes, repositoryScope } from './http/work-guidance-routes.js';
import { registerWorkflowTemplateRoutes } from './http/workflow-template-routes.js';
import { registerWorkroomRoutes } from './http/workroom-routes.js';
import { registerWorkspaceCreationRoutes } from './http/workspace-creation-routes.js';
import { registerWorkspaceFileRoutes } from './http/workspace-file-routes.js';
import { registerWorkspaceListRoutes } from './http/workspace-list-routes.js';
import { registerWorkspaceReferenceRoutes } from './http/workspace-reference-routes.js';
import { registerWorkspaceRoutes } from './http/workspace-routes.js';

// Resolve static files directory
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// In development, the static GUI is built to dist/gui
// In production, it will be served from dist/gui as well
const guiPath = path.join(__dirname, 'gui');

export const app = new Hono();

// The chat reminds the agent of the plan's open questions, so an answer given in the chat closes them.
const conversations = new Conversations(undefined, undefined, () => path.join(getConfigDir(), 'conversations'),
  // Only a plan in the workspace database takes the answer op; a workspace still on PLAN.md is not reminded.
  (cwd) => workspaceNeeds('', cwd).then(({ questions }) => questions.filter(({ dbId }) => dbId).map(({ id, title }) => ({ id, title }))),
  () => loadConfig({ quiet: true }).then(({ continueAtReset }) => continueAtReset === true));

const cliWork = new CliWork(() => path.join(getConfigDir(), 'cli-work.json'));
terminalManager.onCliWork = (root, at) => cliWork.note(root, at);
const cliPrompts = new CliWork(() => path.join(getConfigDir(), 'cli-prompts.json'));
// A new message means the work goes on, whatever an AI said about its goal before.
const workGoesOn = (root: string) => { void takeBackGoalReached(root).catch(() => undefined); };
conversations.onPersonWrote = workGoesOn;
terminalManager.onCliPrompt = (root, at) => { cliPrompts.note(root, at); workGoesOn(root); };

/** Where phones away from home and this computer meet. No relay is built in yet. */
let relay: string | undefined;
let phonesHere: Promise<boolean> | undefined;
/** Whether this computer has the part for phones. Read once, so it is on or off as a whole until the next start. */
const hasPhones = () => phonesHere ??= loadConfig({ quiet: true }).then((config) => {
  const preview = phonePreviewOf(config);
  const address = process.env.CONTEXTSPACE_RELAY ?? preview.relay;
  if (preview.on && address && isRelayAddress(address)) relay = address;
  return preview.on;
});
const phoneAccess: PhoneAccess = new PhoneAccess({
  dir: getConfigDir, computerName: hostname(), get relay() { return relay; },
  handle: async (phone, request) => {
    ringer.phoneAsked(phone.id);
    if (request.ask === 'ring') return phoneAccess.setRing(phone.id, request.with);
    return (PhoneChats.knows(request.ask) ? phoneChats : PhoneWaits.knows(request.ask) ? phoneWaits : phoneTurns).handle(phone, request);
  },
});
const ringer: Ringer = new Ringer({
  phones: () => phoneAccess.ringing(), waiting: (phoneId) => phoneChats.waiting(phoneId),
  ring: (target) => phoneAccess.ring(target), forget: (phoneId, target) => phoneAccess.forgetRing(phoneId, target),
});
conversations.subscribeActivity(() => ringer.changed());
/** A workspace in use, in the folder where the window finds it too. What its own file says about its place is not trusted. */
const activeWorkspace = async (id: string) => {
  const cwd = await workspaceById(id).catch(() => null);
  const feature = cwd && await loadFeatureConfig(cwd);
  return cwd && feature && feature.id === id && !feature.archivedAt ? { id, name: feature.branchName, cwd, since: feature.createdAt } : null;
};
const everyWorkspace = async () => {
  const ids = (await listWorkspaces((await loadConfig()).workspacesDir)).filter(({ archivedAt }) => !archivedAt).map(({ id }) => id);
  return (await Promise.all([...new Set(ids)].map(activeWorkspace))).flatMap((found) => found ?? []);
};
const listChatAgents = cacheChatAgents();
const accountUsage = new AccountUsageReader({
  cwd: () => path.join(getConfigDir(), 'usage'),
  chatReports: () => conversations.reportedLimits(),
});
const phoneChats = new PhoneChats({
  chats: {
    get: (cwd, id) => conversations.getOpen(cwd, id), running: (cwd) => conversations.running(cwd),
    send: (cwd, id, text, options) => conversations.send(cwd, id, text, options),
    enqueue: (cwd, id, queuedId, text, options) => { conversations.enqueue(cwd, id, queuedId, text, options); },
    answerQuestion: (cwd, id, requestId, decision, content) => conversations.answerQuestion(cwd, id, requestId, decision, content),
    answerPermission: (cwd, id, requestId, decision) => conversations.answerPermission(cwd, id, requestId, decision),
    stopTurn: (cwd, id, turnId, participantId) => conversations.stopTurn(cwd, id, turnId, participantId),
    resumeQueue: (cwd, id) => { conversations.resumeQueue(cwd, id); },
    line: {
      edit: (cwd, id, queuedId, text) => conversations.editQueued(cwd, id, queuedId, text),
      remove: (cwd, id, queuedId) => conversations.removeQueued(cwd, id, queuedId),
      now: (cwd, id, queuedId) => conversations.sendQueuedNow(cwd, id, queuedId),
    },
    set: (cwd, id, participantId, kind, value) => conversations[({ model: 'changeModel', effort: 'changeEffort', mode: 'changeMode' } as const)[kind]](cwd, id, value, participantId),
  },
  everyWorkspace, workspace: activeWorkspace, lastQuestion, workspacesOf: (phoneId) => phoneAccess.workspacesOf(phoneId),
  mayApprove: (phoneId) => phoneAccess.mayApprove(phoneId),
  permissionHeading: (entry, name) => permissionHeading(entry as ConversationPermission, name),
  start: phoneStart(conversations, listChatAgents), others: phoneOthers(conversations),
  ringOf: (phoneId) => phoneAccess.ringOf(phoneId), files: phoneFiles(repositoryScope), usage: phoneUsage(accountUsage), waits: true,
});
const phoneWaits = new PhoneWaits({
  workspacesOf: (phoneId) => phoneAccess.workspacesOf(phoneId), workspace: activeWorkspace, everyWorkspace, needs: workspaceNeeds, decide: decideInPlan,
});
const phoneTurns = new PhoneTurns({
  awayAddress: () => phoneAccess.awayAddress,
  // A chat that is not open has no agent to answer, so it never waits for the phone.
  chats: { get: (cwd, id) => conversations.getOpen(cwd, id), send: (cwd, id, text, options) => conversations.send(cwd, id, text, options) },
  lastQuestion, workspacesOf: (phoneId) => phoneAccess.workspacesOf(phoneId),
  workspace: activeWorkspace,
  everyWorkspace,
});

/** The folder of a workspace, or `null` when there is none with this id. */
async function workspaceById(id: string): Promise<string | null> {
  const config = await loadConfig();
  return resolveExactWorkspaceById(config.workspacesDir, id);
}

// The guards come first, and the first route that fits answers.
registerGuards(app);
app.route('/api', dataRoutes(async (id) => {
  const workspacePath = await workspaceById(id);
  if (!workspacePath) throw new Error('Workspace unavailable.');
  return workspacePath;
}));
registerConfigRoutes(app);
registerRepoRoutes(app);
registerWorkspaceListRoutes(app);
registerWorkspaceCreationRoutes(app);
registerWorkspaceRoutes(app, conversations, [cliWork, cliPrompts]);
registerLaunchRoutes(app);
registerTerminalRoutes(app, upgradeWebSocket, async (id) => {
  const config = await loadConfig();
  return resolveExactLaunchWorkspace(config.workspacesDir, resolveWorkspacePath(config.workspacesDir, id));
});
registerServiceRoutes(app);
registerChangeRoutes(app);
registerKnowledgeRoutes(app);
registerWorkGuidanceRoutes(app, workspaceById);
registerPlanFileRoutes(app, workspaceById);
registerRoadRoutes(app, workspaceById);
registerLineNoteRoutes(app, workspaceById);
registerNewsRoutes(app, workspaceById);
registerTestTurnRoutes(app, workspaceById);
registerIncomingRoutes(app, workspaceById);
registerPullRequestRoutes(app, workspaceById);
registerGoToFileRoutes(app, workspaceById);
registerCommitRoutes(app, workspaceById);
registerCommitNotesRoutes(app, workspaceById);
registerQuestionsRoutes(app, workspaceById);
registerViewRoutes(app, workspaceById);
registerWorkspaceReferenceRoutes(app, workspaceById);
registerWorkspaceFileRoutes(app, workspaceById);
registerBoardRoutes(app, workspaceById);
const dashboards = new Dashboards();
const boards = new Boards(dashboards);
registerDashboardRoutes(app, workspaceById, dashboards, {
  boards,
  projects: async () => {
    const { devDir, scanDepth } = await loadConfig();
    return (await scanForRepos(devDir, scanDepth)).map((repo) => repo.path);
  },
});
registerNeedsYouRoute(app, workspaceById);
registerMcpRoutes(app);
registerConversationRoutes(app, (id) => id === DASHBOARD_HELPER_ID ? openDashboardHelper() : workspaceById(id).catch((error) => {
  if (error instanceof PathAccessError) return null;
  throw error;
}), conversations, undefined, listChatAgents, undefined, () => cliWork.all(), () => cliPrompts.all());
registerUsageRoutes(app, accountUsage, { tokens: new TokenUsageReader(), skills: () => readGlobalSkills() });
registerPhoneRoutes(app, phoneAccess, undefined, () => ringer.here(), hasPhones);
registerLifecycleRoutes(app);
registerScreenRoutes(app);
registerEventRoutes(app);
registerStreamRoutes(app);
registerDeliveryRoutes(app);
registerSessionRoutes(app);
registerUpdateRoutes(app, {
  busyAgents: (agent) => conversations.busyAgents(agent),
  subscribeActivity: (listener) => conversations.subscribeActivity(listener),
});
registerWorkflowTemplateRoutes(app);
registerResourceRoutes(app);
registerDomainPackRoutes(app);
registerWorkroomRoutes(app);
registerScheduleRoutes(app);

// Serve index.html explicitly on root endpoint
app.get('/', async (c) => {
  try {
    const html = await fs.readFile(path.join(guiPath, 'index.html'), 'utf-8');
    return c.html(html);
  } catch {
    return c.text('GUI dashboard built assets not found. Run "npm run build" first.', 404);
  }
});

// Serve static assets from GUI build folder. Use the absolute build path
// (serveStatic joins root + request path) so asset serving does not depend on
// the server's cwd — a cwd on another drive made the old cwd-relative path
// resolve wrong and serve a blank GUI, e.g. under `ui --daemon`.
app.use('/*', serveStatic({ root: guiPath }));

// A link that leaves the app (for example a local file path clicked in a
// rendered document) must not strand the user on a bare 404 with no way back:
// page loads that match no route or asset get a page that returns to the app.
// API and asset requests keep the plain 404.
app.get('*', (c) => {
  if (c.req.path.startsWith('/api/') || !(c.req.header('accept') ?? '').includes('text/html')) return c.notFound();
  return c.html(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Page not found · ${BRAND_NAME}</title>
<style>body{font:16px/1.5 system-ui,sans-serif;max-width:32rem;margin:15vh auto;padding:0 1rem;color:#1f2937;background:#fff}@media (prefers-color-scheme:dark){body{color:#e5e7eb;background:#111827}a{color:#93c5fd}}</style></head>
<body><h1>This page isn't part of ${BRAND_NAME}</h1><p>The link you followed points to a file or page the app can't show here.</p><p><a href="/">Back to ${BRAND_NAME}</a></p></body></html>`, 404);
});

export function startServer(
  port = 3000,
  opts: { strictPort?: boolean } = {},
): Promise<{ port: number; server: http.Server }> {
  return new Promise((resolve, reject) => {
    const server = serve({ fetch: app.fetch, port, hostname: '127.0.0.1', websocket: { server: new WebSocketServer({ noServer: true }) } }, (info) => {
      conversations.setRoomBrokerUrl(`http://127.0.0.1:${info.port}/api/internal/conversation-room`);
      // The dashboard server doubles as the host for recurring workspace
      // jobs (nexusflow schedule ...); jobs are re-read from disk each tick.
      void hasPhones().then((here) => (here ? phoneAccess.resume() : undefined)).catch((error: unknown) => console.error('[phones] could not start:', error instanceof Error ? error.message : String(error)));
      startScheduler({ log: (message) => console.log(`[scheduler] ${message}`) });
      // One saved number a day for each dashboard widget the person allowed, also when no dashboard is open.
      const readNumbers = () => void boards.readToday().catch((error) => console.error('[dashboards] could not save today\'s numbers:', error instanceof Error ? error.message : String(error)));
      const firstRead = setTimeout(readNumbers, 60_000), dailyRead = setInterval(readNumbers, 3_600_000);
      firstRead.unref();
      dailyRead.unref();
      server.once('close', () => { clearTimeout(firstRead); clearInterval(dailyRead); });
      resolve({ port: info.port, server });
    }) as http.Server;

    const stopSessions = () => {
      serverEventBus.dispose();
      terminalManager.dispose();
      ringer.close();
      void Promise.allSettled([conversations.dispose(), phoneAccess.close(), drainDbWrites()]).then(() => process.exit(0));
    };
    process.on('SIGTERM', stopSessions);
    process.on('SIGINT', stopSessions);
    server.once('close', () => {
      conversations.setRoomBrokerUrl(null);
      process.removeListener('SIGTERM', stopSessions);
      process.removeListener('SIGINT', stopSessions);
    });

    server.on('close', () => {
      serverEventBus.dispose();
      terminalManager.dispose();
      ringer.close();
      void conversations.dispose();
      void phoneAccess.close();
      void workroomManager.stopOrLeave().catch((error) => {
        console.error('[workroom] failed to stop with the dashboard:', error instanceof Error ? error.message : String(error));
      });
    });

    server.on('error', (e: unknown) => {
      if (getErrorCode(e) === 'EADDRINUSE') {
        // Callers that own their backend pass strictPort so
        // they can rely on the port they requested instead of chasing a silent
        // increment they'd never find.
        if (opts.strictPort) {
          reject(new Error(`Port ${port} is already in use.`));
        } else {
          resolve(startServer(port + 1, opts));
        }
      } else {
        reject(e);
      }
    });
  });
}
