import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { GOAL_TEXT_LIMIT } from './attention.js';
import { readGoalReached, reportGoalReached, takeBackGoalReached } from './goal-reached.js';
import { workspaceNeeds } from './needs-you.js';

let root: string;
const manifest = (extra: object = {}) => writeFile(path.join(root, 'contextspace.json'),
  JSON.stringify({ id: 'demo', branchName: 'demo', description: 'Demo', repos: [], assistants: [], workspacePath: root, createdAt: '2026-01-01T00:00:00Z', ...extra }));
beforeEach(async () => { root = await mkdtemp(path.join(tmpdir(), 'goal-')); await manifest(); });
afterEach(() => rm(root, { recursive: true, force: true }));

describe('goal reached', () => {
  it('is kept with what was not tried, and reaches the list of what needs the user', async () => {
    const said = await reportGoalReached(root, { summary: ' The export\nworks. ', caveats: 'Not tried on Windows.', harness: 'codex' });
    const goal = { summary: 'The export works.', caveats: 'Not tried on Windows.', by: 'codex', at: said.at };
    expect(said).toMatchObject(goal);
    expect(said.message).toContain('Do not archive it yourself');
    expect(await readGoalReached(root)).toEqual(goal);
    expect((await workspaceNeeds('demo', root)).goal).toEqual(goal);
  });

  it('archives nothing', async () => {
    const before = await readFile(path.join(root, 'contextspace.json'), 'utf8');
    await reportGoalReached(root, { summary: 'Done' });
    expect(await readFile(path.join(root, 'contextspace.json'), 'utf8')).toBe(before);
  });

  it('is taken back, also twice, and a later report takes the place of an earlier one', async () => {
    await reportGoalReached(root, { summary: 'One', caveats: 'Two is left' });
    await reportGoalReached(root, { summary: 'Both' });
    expect(await readGoalReached(root)).toMatchObject({ summary: 'Both', by: 'agent' });
    expect(await readGoalReached(root)).not.toHaveProperty('caveats');
    await takeBackGoalReached(root);
    await takeBackGoalReached(root);
    expect(await readGoalReached(root)).toBeNull();
    expect(await workspaceNeeds('demo', root)).not.toHaveProperty('goal');
  });

  it('refuses an empty or too long text, an archived workspace and a folder that is none', async () => {
    await expect(reportGoalReached(root, { summary: '  ' })).rejects.toThrow('Say in the summary');
    await expect(reportGoalReached(root, { summary: 'x'.repeat(GOAL_TEXT_LIMIT + 1) })).rejects.toThrow('text of summary is 301 characters');
    await expect(reportGoalReached(root, { summary: 'x', caveats: 'y'.repeat(GOAL_TEXT_LIMIT + 1) })).rejects.toThrow('text of caveats is 301 characters');
    await manifest({ archivedAt: '2026-02-01T00:00:00Z' });
    await expect(reportGoalReached(root, { summary: 'Done' })).rejects.toThrow('is archived');
    await rm(path.join(root, 'contextspace.json'));
    await expect(reportGoalReached(root, { summary: 'Done' })).rejects.toThrow();
    expect(await readGoalReached(root)).toBeNull();
  });

  it('takes a damaged file for none', async () => {
    await mkdir(path.join(root, '.contextspace'), { recursive: true });
    for (const text of ['{', 'null', '{"summary":"x"}', '{"summary":"x","at":"soon"}', '{"summary":3,"at":"2026-01-01T00:00:00Z"}']) {
      await writeFile(path.join(root, '.contextspace', 'goal-reached.json'), text);
      expect(await readGoalReached(root)).toBeNull();
    }
  });
});
