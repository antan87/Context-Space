import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { goalReachedCommand } from '../commands/goal-reached.js';
import { readGoalReached } from '../core/questions/goal-reached.js';
import type { NexusFlowConfig } from '../types.js';
import { enabledTools, findTool, type ToolContext } from './tools.js';

let root: string;
const tool = () => findTool('report_goal_reached')!;
const call = (args: Record<string, unknown>) => tool().handler(args, { workspacePath: root, config: {} } as unknown as ToolContext);
beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'goal-tool-'));
  await writeFile(path.join(root, 'contextspace.json'),
    JSON.stringify({ id: 'demo', branchName: 'demo', description: 'Demo', repos: [], assistants: [], workspacePath: root, createdAt: '2026-01-01T00:00:00Z' }));
});
afterEach(async () => { vi.restoreAllMocks(); vi.unstubAllEnvs(); await rm(root, { recursive: true, force: true }); });

it('is offered where an agent may ask the user, and says that only the user archives', () => {
  const offered = (role: string) => enabledTools({} as NexusFlowConfig, role).some(({ name }) => name === 'report_goal_reached');
  expect(['developer', 'interactive', 'full', 'readonly', 'ci'].map(offered)).toEqual([true, true, true, false, false]);
  expect(tool().description).toContain('only the user archives');
});

it('records the report, and tells the agent how to put a wrong one right', async () => {
  expect((await call({ summary: 'It works.', caveats: 'Not on Windows.', harness: 'codex' })).isError).toBeFalsy();
  expect(await readGoalReached(root)).toMatchObject({ summary: 'It works.', caveats: 'Not on Windows.', by: 'codex' });
  const refused = await call({ summary: '' });
  expect(refused.isError).toBe(true);
  expect(JSON.stringify(refused.content)).toContain('Say in the summary what was reached.');
});

it('is the same from the command line, named after the tool that runs it', async () => {
  vi.stubEnv('CTXSPACE_HARNESS', 'antigravity');
  const said = vi.spyOn(console, 'log').mockImplementation(() => undefined);
  await goalReachedCommand('It works.', { workspace: root, caveats: 'Not on Windows.' });
  expect(await readGoalReached(root)).toMatchObject({ summary: 'It works.', by: 'antigravity' });
  expect(said.mock.calls.flat().join()).toContain('Do not archive it yourself');
});
