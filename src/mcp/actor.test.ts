/** Who a change made through an MCP tool is saved as, and what the app then says about the steps. */
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.mock('../workspaces/planning-refresh.js', () => ({ refreshPlanningContext: vi.fn(async () => ({ contextRefreshed: true })) }));
import { getStorageProvider, setActiveStorageProvider } from '../core/adapters/registry.js';
import { migrateWorkspace } from '../core/migration/plan-migrate.js';
import { closeAppDb } from '../core/database/workspace-db-app.js';
import { stepActorsForApp } from '../core/plan/roads-app.js';
import { mcpActorName } from './actor.js';
import { findTool } from './tools.js';

let root: string;

beforeEach(async () => {
  setActiveStorageProvider(getStorageProvider('local'));
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'mcp-actor-')));
  await fs.writeFile(path.join(root, 'contextspace.json'), JSON.stringify({ id: 'csv', name: 'CSV', branchName: 'csv', description: '', repos: [], assistants: [] }));
  await fs.writeFile(path.join(root, 'PLAN.md'), '# Export\n\n## Checkpoints\n\n- [ ] CSV\n  - [ ] Write it\n  - [ ] Test it\n');
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await closeAppDb();
  await fs.rm(root, { recursive: true, force: true });
});

it('takes the name the caller gives, then the tool the server was started for, and never the person', async () => {
  expect(await mcpActorName()).toBe('ai');
  vi.stubEnv('CTXSPACE_HARNESS', 'codex');
  expect(await mcpActorName()).toBe('codex');
  expect(await mcpActorName(' ')).toBe('codex');
  expect(await mcpActorName('Claude')).toBe('claude');
  expect(await mcpActorName('User')).toBe('ai');
  vi.stubEnv('CTXSPACE_HARNESS', 'user');
  expect(await mcpActorName()).toBe('ai');
});

it('saves plan, Now and Board changes under that tool when the agent does not say who it is', async () => {
  await migrateWorkspace(root, { by: 'user', findOlderWriters: async () => [], backup: false });
  const call = async (name: string, input: Record<string, unknown>) => {
    const result = await findTool(name)!.handler(input, {
      workspacePath: root, config: { version: '1.0', devDir: root, workspacesDir: root, defaultAssistant: null, scanDepth: 2 },
    });
    expect(result.isError, result.content[0]?.text).not.toBe(true);
    return JSON.parse(result.content[0]!.text);
  };
  const { revision, dbId, checkpoints: [{ steps: [write, test] }] } = await call('read_plan', {});

  vi.stubEnv('CTXSPACE_HARNESS', 'codex');
  await call('change_plan', { ifRevision: revision, dbId, ops: [{ op: 'tick', id: write.id }] });
  vi.stubEnv('CTXSPACE_HARNESS', 'claude');
  await call('set_current_step', { step: test.id });
  expect(await stepActorsForApp(root)).toEqual({
    steps: { [write.id]: { doneBy: 'codex', doneAt: expect.any(String) }, [test.id]: { agents: ['claude'] } },
  });

  await call('board_add_card', { kind: 'note', title: 'Check the header row' });
  expect(JSON.stringify(await call('board_read', {}))).toContain('"claude"');
});
