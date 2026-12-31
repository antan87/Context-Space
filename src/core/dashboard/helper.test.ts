import { EventEmitter } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AcpCliAdapter } from '../../agent/AcpCliAdapter.js';
import { CHAT_HARNESSES } from '../../agent/acp/catalogue.js';
import { Conversations } from '../../agent/conversations.js';
import { enabledTools } from '../../mcp/tools.js';
import { dashboardTools } from '../../mcp/dashboard-tools.js';
import type { NexusFlowConfig } from '../../types.js';
import { Boards } from './boards.js';
import { isDashboardHelper, openDashboardHelper, setOpenBoard } from './helper.js';
import { Dashboards } from './index.js';

let home: string;
beforeEach(async () => { home = await mkdtemp(join(tmpdir(), 'dashboard-helper-')); vi.stubEnv('CONTEXTSPACE_HOME', home); });
afterEach(async () => { vi.unstubAllEnvs(); await rm(home, { recursive: true, force: true, maxRetries: 5 }); });

it('starts every agent in the helper folder with the dashboard tools only, also one that joins to edit', async () => {
  const started: unknown[][] = [];
  const conversations = new Conversations(() => Object.assign(new EventEmitter(), {
    start: async (...args: unknown[]) => { started.push(args); }, send: async () => {}, setMode: async () => {}, stop: async () => {},
  }) as unknown as AcpCliAdapter, undefined, () => join(home, 'records'));
  conversations.setRoomBrokerUrl('http://127.0.0.1:1');
  const folder = await openDashboardHelper(), other = join(home, 'work');
  const id = conversations.start(folder, 'claude', null, undefined, { firstMessage: 'Hello' });
  await vi.waitFor(() => expect(conversations.get(folder)?.entries).toContainEqual(expect.objectContaining({ kind: 'user', text: 'Hello' })));
  conversations.joinParticipant(folder, id, { agent: 'codex', canEdit: true });
  conversations.start(other, 'claude', null);
  await vi.waitFor(() => expect(started).toHaveLength(3));
  expect(started.map((args) => args[2])).toEqual(['dashboards', 'dashboards', 'workspace-write']);
  expect(started[0][4]).toBeUndefined();
  await conversations.dispose();
});

it('gives Claude no tools, settings or servers of its own, and refuses an agent that cannot be held to that', async () => {
  const meta = CHAT_HARNESSES.claude.mcp!.onlyServerMeta!('contextspace-session', 'Help.');
  expect(meta).toMatchObject({ systemPrompt: 'Help.', claudeCode: { options: { tools: [], settingSources: [], strictMcpConfig: true, allowedTools: ['mcp__contextspace-session'] } } });
  for (const harness of ['codex', 'antigravity']) {
    const launch = vi.fn();
    const adapter = new AcpCliAdapter({ executable: 'none', args: [], label: harness, harness, transportFactory: launch });
    const failures: string[] = [];
    for (const event of ['connection_error', 'error', 'system']) adapter.on(event, (said) => failures.push(String(said?.message ?? said)));
    await adapter.start(home, undefined, 'dashboards');
    expect(launch).not.toHaveBeenCalled();
    expect(failures.join(' ')).toContain('cannot be the dashboard helper yet');
  }
});

it('has the dashboard tools and no other', () => {
  const names = enabledTools({} as NexusFlowConfig, 'dashboards', undefined, undefined, 'dashboards').map((tool) => tool.name);
  expect(names.sort()).toEqual(dashboardTools.map((tool) => tool.name).sort());
});

it('reads the dashboard on screen, but changes only one that is named', async () => {
  const boards = new Boards(new Dashboards());
  const folder = await openDashboardHelper();
  expect(isDashboardHelper(folder)).toBe(true);
  const call = async (name: string, args: object) => {
    const { content } = await dashboardTools.find((tool) => tool.name === name)!.handler(args as Record<string, unknown>, { config: {} as NexusFlowConfig, workspacePath: folder });
    return (content[0] as { text: string }).text;
  };
  expect(await call('dashboard_read', {})).toContain('There is no dashboard yet');
  const shop = await boards.create('Shop'), site = await boards.create('Site');
  expect(await call('dashboard_read', {})).toContain('Say which dashboard');
  await setOpenBoard(site.id);
  expect(JSON.parse(await call('dashboard_read', {})).dashboard).toEqual({ id: site.id, name: 'Site' });
  expect(await call('dashboard_add_ready_made', { connection: 'x', names: ['stars'] })).toContain(`Say which dashboard: ${shop.id} (Shop), ${site.id} (Site).`);
});
