import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { enabledTools, findTool, type ToolContext } from './tools.js';
import * as workspace from '../core/workspace/workspace.js';
import { PRIMARY_MANIFEST_FILE } from '../utils/constants.js';
import { SCREEN_EVENTS_FILE } from '../core/board/screen-events.js';
import { setScreenSharing, saveScreenContext } from '../core/board/screen-context.js';
import type { NexusFlowConfig } from '../types.js';

vi.mock('../workspaces/planning-refresh.js', () => ({ refreshPlanningContext: vi.fn(async () => ({ contextRefreshed: true })) }));
vi.mock('../utils/multi-git.js', () => ({ getWorkspaceRepoPaths: vi.fn(async () => []) }));
vi.mock('../core/commits/pull-request-view.js', () => ({
  listPullRequests: vi.fn(async () => ({ pullRequests: [], notes: [], pending: false, seen: [] })),
}));
import { refreshPlanningContext } from '../workspaces/planning-refresh.js';
import { getWorkspaceRepoPaths } from '../utils/multi-git.js';
import { listPullRequests } from '../core/commits/pull-request-view.js';

const config: NexusFlowConfig = { version: '1.0', devDir: '/dev', workspacesDir: '/dev/workspaces', defaultAssistant: null, scanDepth: 2 };

let root: string;
let dir: string;

async function write(file: string, content = 'x\n') {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, content);
}

beforeEach(async () => {
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cs-screen-tools-')));
  dir = path.join(root, 'ws-one');
  await write(path.join(dir, PRIMARY_MANIFEST_FILE), '{}\n');
  await write(path.join(dir, 'plan.md'), '# Plan\n\nStep one\nStep two\n');
  await write(path.join(dir, 'docs', 'notes.md'));
  await write(path.join(dir, 'NexusFlow', 'src', 'a.ts'), 'one\ntwo\nthree\n');
  await write(path.join(dir, 'NexusFlow', '.git', 'config'));
  await write(path.join(dir, 'blob.bin'), 'ab\u0000cd');
  await write(path.join(root, 'outside.txt'), 'secret');
  vi.spyOn(workspace, 'loadFeatureConfig').mockResolvedValue({
    id: 'ws-one', branchName: 'ws-one', description: 'x', mode: 'worktree', repos: [], assistants: [], workspacePath: dir, createdAt: new Date().toISOString(),
  });
  vi.mocked(getWorkspaceRepoPaths).mockResolvedValue([{ name: 'NexusFlow', path: path.join(dir, 'NexusFlow') }]);
  vi.mocked(listPullRequests).mockResolvedValue({
    pullRequests: [
      { repo: 'NexusFlow', number: 562, title: 'Read an answer as a page', state: 'OPEN', url: 'https://github.com/o/r/pull/562' },
    ],
    notes: [],
    pending: false,
    seen: [],
  });
  vi.mocked(refreshPlanningContext).mockClear();
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.mocked(getWorkspaceRepoPaths).mockResolvedValue([]);
  await fs.rm(root, { recursive: true, force: true }).catch(() => {});
});

const ctx = (): ToolContext => ({ config, workspacePath: dir });
const call = async (name: string, args: Record<string, unknown>) => {
  const result = await findTool(name)!.handler(args, ctx());
  const text = result.content[0]!.text;
  return { isError: Boolean(result.isError), text, body: result.isError ? undefined : JSON.parse(text) };
};
const screenLines = async () => (await fs.readFile(path.join(dir, '.contextspace', SCREEN_EVENTS_FILE), 'utf8').catch(() => '')).split('\n').filter(Boolean).map((l) => JSON.parse(l));

describe('registration', () => {
  const names = ['show_in_reader', 'annotate_document', 'suggest_next', 'get_screen_context'];

  it('registers every screen tool with a strict schema and the right read-only hint', () => {
    for (const name of names) {
      const tool = findTool(name)!;
      expect(tool, name).toBeDefined();
      expect(tool.inputSchema).toMatchObject({ additionalProperties: false });
      expect(tool.annotations).toMatchObject({ destructiveHint: false, openWorldHint: false, readOnlyHint: name === 'get_screen_context' });
    }
  });

  it('tells the AI the rules in the descriptions', () => {
    expect(findTool('show_in_reader')!.description).toMatch(/only shows/i);
    expect(findTool('get_screen_context')!.description).toMatch(/do not ask the user to switch it on/i);
  });

  it('is offered to developer, interactive and full sessions only, and can be switched off by name', () => {
    for (const role of ['developer', 'interactive', 'full'] as const) {
      const offered = enabledTools(config, role).map((t) => t.name);
      for (const name of names) expect(offered, `${role} ${name}`).toContain(name);
    }
    for (const role of ['readonly', 'review', 'ci'] as const) {
      const offered = enabledTools(config, role).map((t) => t.name);
      for (const name of names) expect(offered, `${role} ${name}`).not.toContain(name);
    }
    expect(enabledTools(config, 'full', undefined, ['show_in_reader']).map((t) => t.name)).not.toContain('show_in_reader');
  });

  it('rejects input it does not know, so a typo is not silently ignored', async () => {
    const result = await call('show_in_reader', { path: 'plan.md', colour: 'red' });
    expect(result.isError).toBe(true);
    expect(await screenLines()).toEqual([]);
  });

  it('says so, plainly, when the workspace does not exist', async () => {
    vi.mocked(workspace.loadFeatureConfig).mockResolvedValue(null as never);
    const result = await call('suggest_next', { title: 'x', reason: 'y' });
    expect(result).toMatchObject({ isError: true, text: 'Workspace not found.' });
  });
});

describe('show_in_reader', () => {
  it('opens a document in the workspace folder and chooses the document view from its name', async () => {
    const { body } = await call('show_in_reader', { path: 'plan.md', line: 3, note: 'The risky step' });
    expect(body).toMatchObject({ status: 'shown', view: 'document', path: 'plan.md', line: 3 });
    expect(await screenLines()).toEqual([expect.objectContaining({ kind: 'screen_event', event: 'show', payload: { view: 'document', path: 'plan.md', line: 3, note: 'The risky step' } })]);
  });

  it('opens a file in a repository relative to that repository and chooses the file view', async () => {
    const { body } = await call('show_in_reader', { path: 'NexusFlow/src/a.ts', line: 2, endLine: 3 });
    expect(body).toMatchObject({ view: 'file', repo: 'NexusFlow', path: 'src/a.ts' });
    expect((await screenLines())[0].payload).toEqual({ view: 'file', repo: 'NexusFlow', path: 'src/a.ts', line: 2, endLine: 3 });
  });

  it('shows every change in a repository when given only the repository', async () => {
    const { body } = await call('show_in_reader', { repo: 'nexusflow' });
    expect(body).toMatchObject({ view: 'diff', repo: 'NexusFlow' });
    expect((await screenLines())[0].payload).toEqual({ view: 'diff', repo: 'NexusFlow' });
  });

  it('shows one file as a diff when asked', async () => {
    const { body } = await call('show_in_reader', { path: 'src/a.ts', view: 'diff' });
    expect(body).toMatchObject({ view: 'diff', repo: 'NexusFlow', path: 'src/a.ts' });
  });

  it.each([
    ['a path outside the workspace', { path: '../outside.txt' }, /outside/i],
    ['an absolute path outside the workspace', { path: '/etc/passwd' }, /outside/i],
    ['a file that does not exist', { path: 'nope.md' }, /does not exist/],
    ['Git internals', { path: 'NexusFlow/.git/config' }, /Git internals/],
    ['a folder shown as a document', { path: 'docs' }, /folder/],
    ['nothing to show', {}, /Give a path/],
    ['a document view with no path', { view: 'document', repo: 'NexusFlow' }, /Give a path/],
    ['an unknown repository', { repo: 'ghost' }, /not a repository/],
    ['an end line with no line', { path: 'plan.md', endLine: 4 }, /endLine needs a line/],
    ['an end line before the line', { path: 'plan.md', line: 5, endLine: 2 }, /cannot come before/],
    ['a line of zero', { path: 'plan.md', line: 0 }, /line/],
    ['a note that is too long', { path: 'plan.md', note: 'x'.repeat(301) }, /note/],
  ])('refuses %s with a clear message and writes nothing', async (_n, args, message) => {
    const result = await call('show_in_reader', args);
    expect(result.isError).toBe(true);
    expect(result.text).toMatch(message);
    expect(await screenLines()).toEqual([]);
  });

  it('refuses a symlink that leads out of the workspace', async () => {
    await fs.symlink(root, path.join(dir, 'escape'));
    const result = await call('show_in_reader', { path: 'escape/outside.txt' });
    expect(result).toMatchObject({ isError: true });
    expect(result.text).toMatch(/outside/i);
    expect(await screenLines()).toEqual([]);
  });

  it('ignores the same call made twice and says the user already has it', async () => {
    await call('show_in_reader', { harness: 'claude', path: 'plan.md' });
    const again = await call('show_in_reader', { harness: 'claude', path: 'plan.md' });
    expect(again.body).toMatchObject({ status: 'already_shown', message: expect.stringContaining('already') });
    expect(await screenLines()).toHaveLength(1);
  });

  it('never changes the file it shows', async () => {
    const before = await fs.readFile(path.join(dir, 'plan.md'), 'utf8');
    await call('show_in_reader', { path: 'plan.md', line: 2 });
    expect(await fs.readFile(path.join(dir, 'plan.md'), 'utf8')).toBe(before);
  });

  describe('view: pull-request', () => {
    it('defaults to the branch’s one open pull request and uses the cached list', async () => {
      const { isError, body } = await call('show_in_reader', { view: 'pull-request', tab: 'checks' });
      expect(isError).toBe(false);
      expect(body).toMatchObject({ status: 'shown', view: 'pull-request', repo: 'NexusFlow', number: 562, tab: 'checks' });
      expect(listPullRequests).toHaveBeenCalledWith(dir, { refresh: false });
      expect((await screenLines())[0].payload).toEqual({
        view: 'pull-request', repo: 'NexusFlow', number: 562, tab: 'checks',
      });
    });

    it('opens a pull request at a file, line or comment (by id or GitHub URL)', async () => {
      const byFile = await call('show_in_reader', { view: 'pull-request', path: 'src/a.ts', line: 11 });
      expect(byFile.isError).toBe(false);
      expect(byFile.body).toMatchObject({ view: 'pull-request', repo: 'NexusFlow', number: 562, path: 'src/a.ts', line: 11 });
      // A folder named like the repository can be real: the path is kept, and the PR view matches it to the PR's files.
      const repoFolder = await call('show_in_reader', { view: 'pull-request', path: 'NexusFlow/Program.cs' });
      expect(repoFolder.body).toMatchObject({ path: 'NexusFlow/Program.cs' });

      const byUrl = await call('show_in_reader', {
        view: 'pull-request',
        tab: 'comments',
        comment: 'https://github.com/o/r/pull/562#discussion_r202',
      });
      expect(byUrl.isError).toBe(false);
      expect(byUrl.body).toMatchObject({ view: 'pull-request', repo: 'NexusFlow', number: 562, tab: 'comments', comment: 'discussion_r202' });

      const byId = await call('show_in_reader', { view: 'pull-request', comment: 'issuecomment-303' });
      expect(byId.isError).toBe(false);
      expect(byId.body).toMatchObject({ comment: 'issuecomment-303' });
    });

    it('shows an Azure discussion comment with a unique canonical URL and rejects foreign links', async () => {
      const url = 'https://dev.azure.com/org/project/_git/repo/pullrequest/562';
      vi.mocked(listPullRequests).mockResolvedValue({
        pullRequests: [{ host: 'azure', repo: 'NexusFlow', number: 562, title: 'Update service', state: 'OPEN', url }],
        notes: [], pending: false, seen: [],
      });
      const comment = url + '?discussionId=12#comment-2';
      const result = await call('show_in_reader', { view: 'pull-request', comment: url + '?discussionId=12&extra=discard#comment-2' });
      expect(result.isError).toBe(false);
      expect(result.body).toMatchObject({ comment });
      expect((await screenLines())[0].payload).toMatchObject({ comment });
      const foreign = await call('show_in_reader', { view: 'pull-request', comment: comment.replace('/org/', '/other/') });
      expect(foreign.isError).toBe(true);
      expect(await screenLines()).toHaveLength(1);
    });

    it('refuses an unknown number, unknown repo, foreign comment, or PR fields on non-PR views', async () => {
      const unknownNum = await call('show_in_reader', { view: 'pull-request', number: 999 });
      expect(unknownNum.isError).toBe(true);
      expect(unknownNum.text).toMatch(/#999/);

      const unknownRepo = await call('show_in_reader', { view: 'pull-request', repo: 'ghost' });
      expect(unknownRepo.isError).toBe(true);
      expect(unknownRepo.text).toMatch(/not a repository/i);

      const foreignRepoComment = await call('show_in_reader', {
        view: 'pull-request',
        comment: 'https://github.com/other/repo/pull/562#discussion_r202',
      });
      expect(foreignRepoComment.isError).toBe(true);
      expect(foreignRepoComment.text).toMatch(/not on/i);

      const foreignPrComment = await call('show_in_reader', {
        view: 'pull-request',
        comment: 'https://github.com/o/r/pull/563#discussion_r202',
      });
      expect(foreignPrComment.isError).toBe(true);
      expect(foreignPrComment.text).toMatch(/not on/i);

      const badComment = await call('show_in_reader', { view: 'pull-request', comment: 'not-a-comment' });
      expect(badComment.isError).toBe(true);

      const wrongView = await call('show_in_reader', { view: 'file', path: 'plan.md', tab: 'comments' });
      expect(wrongView.isError).toBe(true);

      expect(await screenLines()).toEqual([]);
    });

    it('requires repo when several repositories have open pull requests', async () => {
      vi.mocked(getWorkspaceRepoPaths).mockResolvedValue([
        { name: 'NexusFlow', path: path.join(dir, 'NexusFlow') },
        { name: 'Docs', path: path.join(dir, 'Docs') },
      ]);
      vi.mocked(listPullRequests).mockResolvedValue({
        pullRequests: [
          { repo: 'NexusFlow', number: 562, title: 'A', state: 'OPEN', url: 'https://github.com/o/r/pull/562' },
          { repo: 'Docs', number: 12, title: 'B', state: 'OPEN', url: 'https://github.com/o/docs/pull/12' },
        ],
        notes: [],
        pending: false,
        seen: [],
      });
      const ambiguous = await call('show_in_reader', { view: 'pull-request' });
      expect(ambiguous.isError).toBe(true);
      expect(ambiguous.text).toMatch(/repo/i);

      const picked = await call('show_in_reader', { view: 'pull-request', repo: 'Docs' });
      expect(picked.isError).toBe(false);
      expect(picked.body).toMatchObject({ repo: 'Docs', number: 12 });
    });
  });
});

describe('annotate_document', () => {
  it('PA1 saves a range and its anchor while preserving the screen event', async () => {
    const result = await call('annotate_document', { path: 'plan.md', line: 3, endLine: 4, text: 'Range answer', harness: 'codex' });
    expect(result.isError).toBe(false);
    const stored = JSON.parse(await fs.readFile(path.join(dir, '.contextspace/line-notes.json'), 'utf8'));
    expect(stored.notes[0]).toMatchObject({ line: 3, endLine: 4, anchor: 'Step one\nStep two', harness: 'codex' });
    expect((await screenLines())[0]).toMatchObject({ event: 'annotate', payload: { line: 3, endLine: 4 } });
  });
  it.each([[3, 2], [3, 99]])('PA1 rejects invalid range %i..%i with a range error', async (line, endLine) => {
    const result = await call('annotate_document', { path: 'plan.md', line, endLine, text: 'Invalid' });
    expect(result.isError).toBe(true);
    expect(result.text).toMatch(/before|has 4 lines/);
  });
  it('PA1 old single-line calls also save a lasting anchor', async () => {
    await call('annotate_document', { path: 'plan.md', line: 3, text: 'Old call' });
    const stored = JSON.parse(await fs.readFile(path.join(dir, '.contextspace/line-notes.json'), 'utf8'));
    expect(stored.notes[0]).toMatchObject({ line: 3, endLine: 3, anchor: 'Step one' });
  });

  it('leaves a note on a real line, defaulting to a question', async () => {
    const { body } = await call('annotate_document', { path: 'plan.md', line: 3, text: 'Does this break the order?' });
    expect(body).toMatchObject({ status: 'shown', path: 'plan.md', line: 3 });
    expect((await screenLines())[0]).toMatchObject({ event: 'annotate', payload: { path: 'plan.md', line: 3, text: 'Does this break the order?', tag: 'question' } });
  });

  it('accepts the last line and refuses one past it, saying how many there are', async () => {
    expect((await call('annotate_document', { path: 'NexusFlow/src/a.ts', line: 3, text: 'ok', tag: 'todo' })).isError).toBe(false);
    const result = await call('annotate_document', { path: 'NexusFlow/src/a.ts', line: 4, text: 'too far' });
    expect(result).toMatchObject({ isError: true });
    expect(result.text).toContain('has 3 lines');
  });

  it('does not try to count lines in a binary file', async () => {
    expect((await call('annotate_document', { path: 'blob.bin', line: 99, text: 'x' })).isError).toBe(false);
  });

  it.each([
    ['text that is missing', { path: 'plan.md', line: 1 }],
    ['a line that is missing', { path: 'plan.md', text: 'x' }],
    ['a path outside', { path: '../outside.txt', line: 1, text: 'x' }],
    ['a folder', { path: 'docs', line: 1, text: 'x' }],
    ['an unknown tag', { path: 'plan.md', line: 1, text: 'x', tag: 'urgent' }],
  ])('refuses %s', async (_n, args) => {
    expect((await call('annotate_document', args)).isError).toBe(true);
    expect(await screenLines()).toEqual([]);
  });

  it('does not repeat an identical note', async () => {
    const args = { harness: 'claude', path: 'plan.md', line: 2, text: 'Same note', tag: 'risk' };
    await call('annotate_document', args);
    expect((await call('annotate_document', args)).body.status).toBe('already_shown');
    expect(await screenLines()).toHaveLength(1);
  });
});

describe('suggest_next', () => {
  it('records the suggestion with its reason', async () => {
    const { body } = await call('suggest_next', { title: 'Answer two questions', reason: 'The build is paused on them' });
    expect(body).toMatchObject({ status: 'shown', title: 'Answer two questions' });
    expect((await screenLines())[0]).toMatchObject({ event: 'next', payload: { title: 'Answer two questions', reason: 'The build is paused on them' } });
  });

  it('can point at a file, which must be inside the workspace', async () => {
    expect((await call('suggest_next', { title: 'Read it', reason: 'Written', path: 'plan.md', line: 2 })).isError).toBe(false);
    expect((await screenLines())[0].payload).toMatchObject({ path: 'plan.md', line: 2 });
    expect((await call('suggest_next', { title: 'Read it', reason: 'Written', path: '../outside.txt' })).isError).toBe(true);
  });

  it.each([['no reason', { title: 'x' }], ['no title', { reason: 'x' }], ['a very long title', { title: 'x'.repeat(121), reason: 'y' }]])('refuses %s', async (_n, args) => {
    expect((await call('suggest_next', args)).isError).toBe(true);
  });
});

describe('get_screen_context', () => {
  it('says sharing is off, and tells the AI to ask in the chat, by default', async () => {
    const { body } = await call('get_screen_context', {});
    expect(body).toMatchObject({ shared: false });
    expect(body.message).toMatch(/chat/);
  });

  it('returns the view once the user has switched sharing on', async () => {
    await setScreenSharing(dir, true);
    await saveScreenContext(dir, { viewing: { path: 'plan.md', line: 3 }, selection: 'Step two' });
    const { body } = await call('get_screen_context', {});
    expect(body).toMatchObject({ shared: true, context: { viewing: { path: 'plan.md', line: 3 }, selection: 'Step two' } });
  });

  it('returns nothing after sharing is switched off again', async () => {
    await setScreenSharing(dir, true);
    await saveScreenContext(dir, { selection: 'private' });
    await setScreenSharing(dir, false);
    const { text } = await call('get_screen_context', {});
    expect(text).not.toContain('private');
  });
});

describe('set_current_step', () => {
  const planFile = () => path.join(dir, 'PLAN.md');
  const nowFile = () => path.join(dir, '.contextspace', 'plan-now.json');

  it('is registered as a tool that only says where the AI is, and is offered with the screen tools', () => {
    const tool = findTool('set_current_step')!;
    expect(tool.inputSchema).toMatchObject({ additionalProperties: false });
    expect(tool.annotations).toMatchObject({ destructiveHint: false, readOnlyHint: false });
    expect(tool.description).toMatch(/PLAN\.md is not changed/);
    expect(enabledTools(config, 'full').map((t) => t.name)).toContain('set_current_step');
  });

  it('records the step under the AI tool name, clears it, and never touches PLAN.md', async () => {
    const text = '# Plan\n\n## Checkpoints\n\n- [ ] One\n  - [ ] Build the thing\n  - [ ] Test the thing\n';
    await fs.writeFile(planFile(), text);
    const set = await call('set_current_step', { step: 'Build the', harness: 'Claude' });
    expect(set.body).toMatchObject({ step: 'Build the thing' });
    expect(JSON.parse(await fs.readFile(nowFile(), 'utf8'))).toMatchObject({ key: 'build-the-thing', by: 'claude' });
    expect(await fs.readFile(planFile(), 'utf8')).toBe(text);
    expect((await call('set_current_step', { clear: true })).body).toMatchObject({ cleared: true });
    await expect(fs.access(nowFile())).rejects.toThrow();
  });

  it('takes the full words of a step over 300 characters', async () => {
    const long = `Build the long thing ${'with every part spelled out, '.repeat(40)}done`;
    expect(long.length).toBeGreaterThan(1000);
    await fs.writeFile(planFile(), `# Plan\n\n## Checkpoints\n\n- [ ] One\n  - [ ] ${long}\n`);
    const set = await call('set_current_step', { step: long });
    expect(set.body).toMatchObject({ step: long });
    expect(JSON.parse(await fs.readFile(nowFile(), 'utf8'))).toMatchObject({ by: 'ai' });
  });

  it('says why when the step is unknown or missing', async () => {
    await fs.writeFile(planFile(), '# Plan\n\n## Checkpoints\n\n- [ ] One\n  - [ ] Build the thing\n');
    expect((await call('set_current_step', { step: 'nothing like it' })).isError).toBe(true);
    expect((await call('set_current_step', {})).isError).toBe(true);
  });
});
