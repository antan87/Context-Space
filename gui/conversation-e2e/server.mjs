// Run with GUI_DIST pointing to an out-of-tree GUI build. This server has no
// Git fixture and exposes conversation writes only against its temporary workspace.
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Hono } from 'hono';
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { prepareConversationAdapter } from '../../dist/agent/AcpCliAdapter.js';
import { CHAT_HARNESSES } from '../../dist/agent/acp/catalogue.js';
import { cacheChatAgents, inspectChatAgents } from '../../dist/agent/acp/installation.js';
import { Conversations } from '../../dist/agent/conversations.js';
import { loadConfig } from '../../dist/core/workspace/config.js';
import { registerTerminalRoutes } from '../../dist/terminal/routes.js';
import { registerConversationRoutes } from '../../dist/http/conversation-routes.js';

if (!process.env.GUI_DIST) throw new Error('Set GUI_DIST to the out-of-tree GUI build.');
// A test that restarts the server names the folder, so the second one finds what the first one saved.
const root = process.env.CONVERSATION_TEST_ROOT ?? await mkdtemp(join(process.env.CONVERSATION_TEST_SCRATCH ?? tmpdir(), 'conversation-e2e-'));
const configHome = join(root, 'config');
process.env.CONTEXTSPACE_HOME = configHome;
process.env.NEXUSFLOW_HOME = configHome;
if (!process.env.PM2_HOME?.startsWith('/tmp/')) process.env.PM2_HOME = '/tmp/snc-pm';
const workspace = join(root, 'workspaces', 'demo');
await mkdir(configHome, { recursive: true });
await writeFile(join(configHome, 'config.json'), JSON.stringify({
  version: '1.0.0', devDir: root, workspacesDir: dirname(workspace), storageProvider: 'local',
}));
const workspaces = new Map(['demo', 'beta', 'gamma', 'picker', 'picker-draft', 'resume', 'files', 'wire', 'wire-ask', 'left', 'right', 'pair', 'several'].map((id) => [id, join(dirname(workspace), id)]));
for (const [id, cwd] of workspaces) {
  await mkdir(cwd, { recursive: true });
  await writeFile(join(cwd, 'contextspace.json'), JSON.stringify({
    id, branchName: id, name: id === 'demo' ? 'Keep conversation drafts' : id,
    description: 'Keep the half-written message', workspacePath: cwd, repos: [],
    assistants: [], createdAt: '2026-12-13T00:00:00.000Z',
  }));
}
for (const harness of ['.claude', '.agents']) {
  const skill = join(workspace, harness, 'skills', 'grill-me');
  await mkdir(skill, { recursive: true });
  await writeFile(join(skill, 'SKILL.md'), '---\nname: grill-me\ndescription: Interview the user about a design.\n---\n');
}

const fake = fileURLToPath(new URL('../../src/agent/fixtures/fake-acp-agent.mjs', import.meta.url));
const fakeArgs = (agent) => [fake, '--profile', join(dirname(fake), 'acp-profiles', agent + '.json'), '--own-session'];
const lookup = {
  env: { CODEX_CONFIG: '{}' },
  resolveInstalled: () => ({
    executable: fake, launch: { command: process.execPath, args: [fake], shell: false },
    path: process.env.PATH ?? '', status: { usable: true },
  }),
  resolveDirect: () => ({
    launch: { command: process.execPath, args: fakeArgs('antigravity'), shell: false },
    path: process.env.PATH ?? '',
  }),
  probe: async () => ({ exitCode: 0, stdout: '{"loggedIn":true}' }),
};
// The catalog probe starts a temporary process too. Every lookup here must use the fixture.
for (const [agent, harness] of Object.entries(CHAT_HARNESSES)) {
  const find = harness.find;
  harness.find = (_context, checkSignIn) => find({ ...lookup, bridgeArgs: fakeArgs(agent) }, checkSignIn);
}
const conversations = new Conversations((agent) => prepareConversationAdapter(agent, {}, 1_000), undefined, () => join(configHome, 'conversations'), undefined,
  () => loadConfig({ quiet: true }).then(({ continueAtReset }) => continueAtReset === true));
const server = new Hono();
console.log(`Conversation test PID ${process.pid}`);
const { app } = await import('../../dist/server.js');
registerTerminalRoutes(server, () => () => new Response(null, { status: 501 }), async () => workspace);
// The fake agent's past sessions (fake-acp-agent.mjs) count as this workspace's sessions.
const findSession = async (cwd, _agent, sessionId) => sessionId.startsWith('5e55a0e0-') ? { cwd } : null;
registerConversationRoutes(server, async (id) => workspaces.get(id) ?? null, conversations, undefined,
  cacheChatAgents(() => inspectChatAgents()), findSession);
server.get('*', serveStatic({ root: resolve(process.env.GUI_DIST), index: 'index.html' }));
server.route('/', app);

const port = Number(process.env.PLAYWRIGHT_PORT ?? 3470);
serve({ fetch: server.fetch, hostname: '127.0.0.1', port }, () => console.log(`Conversation test app on ${port}`));
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => void conversations.dispose().finally(() => process.exit(0)));
}
