import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { addCommitNote } from './commit-notes.js';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { execa } from 'execa';
import { LocalStorageAdapter } from '../adapters/local-storage.js';
import { setActiveStorageProvider } from '../adapters/registry.js';
import { readPlanFile } from '../plan/plan-file-store.js';
import { renderNews } from '../../commands/news.js';
import { NEWS_LIMIT, NewsChangedError, markSeen, newsReaderName, recentCommits, whatsNew } from './whats-new.js';

// Well in the past, so a time marked "now" is never in the future of the machine running the tests.
const NOW = new Date('2026-06-17T12:00:00.000Z');
const ago = (hours: number) => new Date(NOW.getTime() - hours * 3_600_000);
const day = (daysAgo: number) => ago(24 * daysAgo).toISOString().slice(0, 10);

let root: string;
let api: string;
let counter = 0;

const write = async (file: string, content = 'text', modified?: Date) => {
  const target = path.join(root, file);
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, content);
  if (modified) await fs.utimes(target, modified, modified);
};

/** A commit in the api repository, made by `author` at `when`. */
const commit = async (subject: string, when: Date, author = 'Anna') => {
  await fs.writeFile(path.join(api, `file-${++counter}.txt`), subject);
  const date = when.toISOString().replace(/\.\d{3}Z$/, 'Z');
  const env = { GIT_AUTHOR_NAME: author, GIT_AUTHOR_EMAIL: 'a@example.com', GIT_AUTHOR_DATE: date, GIT_COMMITTER_NAME: author, GIT_COMMITTER_EMAIL: 'a@example.com', GIT_COMMITTER_DATE: date };
  await execa('git', ['add', '.'], { cwd: api, env });
  await execa('git', ['commit', '-m', subject], { cwd: api, env });
  return (await execa('git', ['rev-parse', 'HEAD'], { cwd: api })).stdout;
};

const planChange = (by: string, text: string, when: Date, action = 'ticked', kind = 'step') =>
  JSON.stringify({ at: when.toISOString(), by, action, kind, key: text.toLowerCase().replace(/\W+/g, '-'), text });
const writePlanLog = (...lines: string[]) => write('.contextspace/plan-changes.jsonl', `${lines.join('\n')}\n`);

const knowledge = (...entries: Array<[string, string]>) =>
  write('contextspace-knowledge.md', `# Knowledge\n\n## Decisions\n\n${entries.map(([date, title]) => `### ${date} — ${title}\n**Decision:** Because.\n`).join('\n')}`);

const seenFile = () => path.join(root, '.contextspace/seen.json');
const readSeen = async () => JSON.parse(await fs.readFile(seenFile(), 'utf8'));

beforeEach(async () => {
  setActiveStorageProvider(new LocalStorageAdapter());
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'whats-new-')));
  api = path.join(root, 'api');
  await fs.mkdir(api);
  await execa('git', ['init', '-b', 'main'], { cwd: api });
  await write('contextspace.json', JSON.stringify({ id: 'reports', name: 'Reports', branchName: 'reports', repos: [api], assistants: [], workspacePath: root }));
});
afterEach(async () => { await fs.rm(root, { recursive: true, force: true }); });

describe('a first look', () => {
  it('reaches back three days in every section, and says it is a first look', async () => {
    await write('docs/export-flow.png', 'png', ago(1));
    await write('docs/old-notes.md', 'old', ago(24 * 5));
    await commit('Start the exporter', ago(24 * 4));
    await commit('Fix rounding in totals', ago(2));
    await knowledge([day(1), 'Plan md has its own lock'], [day(7), 'An older gotcha']);
    await writePlanLog(planChange('claude', 'Write the CSV writer', ago(24 * 4)), planChange('claude', 'Add the Export button', ago(1)));

    const news = await whatsNew(root, 'user', { now: NOW });

    expect(news).toMatchObject({ reader: 'user', basis: 'first-look', from: ago(72).toISOString(), empty: false });
    expect(news.documents.items.map((document) => [document.name, document.change])).toEqual([['docs/export-flow.png', 'changed']]);
    expect(news.commits).toEqual([{ repo: 'api', commits: [{ sha: expect.stringMatching(/^[0-9a-f]{7,}$/), subject: 'Fix rounding in totals', author: 'Anna', at: ago(2).toISOString() }], more: 0 }]);
    expect(news.knowledge.items.map((entry) => entry.title)).toEqual(['Plan md has its own lock']);
    expect(news.plan.items.map((change) => `${change.by} ${change.action} ${change.text}`)).toEqual(['claude ticked Add the Export button']);
  });

  it('says nothing changed for a workspace with nothing in the window', async () => {
    const news = await whatsNew(root, 'user', { now: NOW });
    expect(news).toMatchObject({ basis: 'first-look', empty: true, problems: [] });
    expect(news.commits).toEqual([{ repo: 'api', commits: [], more: 0 }]);
  });
});

describe('since the reader last looked', () => {
  it('shows only what is new in each section, and keeps the other readers apart', async () => {
    await write('docs/notes.md', 'one', ago(7));
    const first = await commit('Start the exporter', ago(7));
    await knowledge([day(0), 'First lesson']);
    await whatsNew(root, 'claude', { now: ago(5), mark: true });
    expect((await readSeen()).readers.claude).toMatchObject({ at: ago(5).toISOString(), repos: { api: first }, knowledge: [`${day(0)}-first-lesson`], documents: ['docs/notes.md'] });

    await write('docs/export-flow.png', 'png', ago(1));
    await write('docs/notes.md', 'two', ago(2));
    await commit('Fix rounding in totals', ago(3), 'Anna');
    await commit('Add the CSV writer', ago(1), 'Ben');
    await knowledge([day(0), 'First lesson'], [day(0), 'Second lesson']);
    await writePlanLog(planChange('codex', 'Write the CSV writer', ago(2)), planChange('claude', 'Add the Export button', ago(1)), planChange('user', 'Export archived reports?', ago(7), 'answered', 'decision'));

    const news = await whatsNew(root, 'claude', { now: NOW });

    expect(news).toMatchObject({ basis: 'last-look', from: ago(5).toISOString() });
    expect(news.documents.items.map((document) => `${document.name} ${document.change}`)).toEqual(['docs/export-flow.png added', 'docs/notes.md changed']);
    expect(news.commits[0]!.commits.map((entry) => `${entry.subject} (${entry.author})`)).toEqual(['Add the CSV writer (Ben)', 'Fix rounding in totals (Anna)']);
    expect(news.knowledge.items.map((entry) => entry.title)).toEqual(['Second lesson']);
    // The reader's own plan change is left out, and so is one from before they looked.
    expect(news.plan.items.map((change) => `${change.by} ${change.text}`)).toEqual(['codex Write the CSV writer']);

    // Another reader has not looked yet: they see all of it in their first window.
    const other = await whatsNew(root, 'codex', { now: NOW });
    expect(other.basis).toBe('first-look');
    expect(other.commits[0]!.commits).toHaveLength(3);
    expect(other.knowledge.items).toHaveLength(2);
  });

  it('shows the same changes again until the reader marks them seen, and not after', async () => {
    await commit('Start the exporter', ago(9));
    await whatsNew(root, 'claude', { now: ago(8), mark: true });
    await commit('Fix rounding in totals', ago(1));

    const peeked = await whatsNew(root, 'claude', { now: NOW });
    expect((await whatsNew(root, 'claude', { now: NOW })).commits).toEqual(peeked.commits);
    expect(peeked.commits[0]!.commits).toHaveLength(1);
    expect((await readSeen()).readers.claude.at).toBe(ago(8).toISOString());

    await whatsNew(root, 'claude', { now: NOW, mark: true });
    const after = await whatsNew(root, 'claude', { now: new Date(NOW.getTime() + 60_000) });
    expect(after).toMatchObject({ empty: true, basis: 'last-look', from: NOW.toISOString() });
  });

  it('finds a commit made after the last look by its place in the history, even when its date is older', async () => {
    await commit('Start the exporter', ago(9));
    await whatsNew(root, 'claude', { now: NOW, mark: true });
    await commit('Made after, dated before', ago(20));
    const next = await whatsNew(root, 'claude', { now: new Date(NOW.getTime() + 60_000) });
    expect(next.commits[0]!.commits.map((entry) => entry.subject)).toEqual(['Made after, dated before']);
  });

  it('does not mark a first look just because the list was read for a screen', async () => {
    await commit('Start the exporter', ago(9));
    const held = await whatsNew(root, 'user', { now: ago(1), pending: true });
    const seen = await readSeen();
    expect(seen.readers).toEqual({});
    expect(seen.pending.user).toMatchObject({ at: ago(1).toISOString(), repos: { api: expect.any(String) } });
    expect((await whatsNew(root, 'user', { now: NOW })).basis).toBe('first-look');
    expect(held.basis).toBe('first-look');
  });

  it('marks exactly the list the screen showed: what landed after it is shown next time', async () => {
    const first = await commit('Start the exporter', ago(9));
    await knowledge([day(0), 'First lesson']);
    const shown = await whatsNew(root, 'user', { now: ago(1), pending: true });
    expect(shown.commits[0]!.commits).toHaveLength(1);

    // Between reading the list and saying it was seen:
    await commit('Landed after the list was read', ago(0.5));
    await knowledge([day(0), 'First lesson'], [day(0), 'Second lesson']);
    await markSeen(root, 'user', shown.at);

    const seen = await readSeen();
    expect(seen.readers.user).toMatchObject({ at: shown.at, repos: { api: first }, knowledge: [`${day(0)}-first-lesson`] });
    expect(seen.pending).toEqual({});
    const next = await whatsNew(root, 'user', { now: NOW });
    expect(next).toMatchObject({ basis: 'last-look', from: shown.at });
    expect(next.commits[0]!.commits.map((entry) => entry.subject)).toEqual(['Landed after the list was read']);
    expect(next.knowledge.items.map((entry) => entry.title)).toEqual(['Second lesson']);
  });

  it('refuses to mark a list that is not the one last shown, and marks nothing', async () => {
    await commit('Start the exporter', ago(9));
    await expect(markSeen(root, 'user', ago(1))).rejects.toThrow(new NewsChangedError().message);

    const older = await whatsNew(root, 'user', { now: ago(2), pending: true });
    const newer = await whatsNew(root, 'user', { now: ago(1), pending: true });
    await expect(markSeen(root, 'user', older.at)).rejects.toBeInstanceOf(NewsChangedError);
    await expect(markSeen(root, 'codex', newer.at)).rejects.toBeInstanceOf(NewsChangedError);
    expect((await readSeen()).readers).toEqual({});

    // A look another way (the CLI) in between makes the screen's list out of date too.
    await whatsNew(root, 'user', { now: ago(0.5), mark: true });
    await expect(markSeen(root, 'user', newer.at)).rejects.toBeInstanceOf(NewsChangedError);
    expect((await readSeen()).readers.user.at).toBe(ago(0.5).toISOString());
  });

  it('marks a list once: asking again for the same one is refused', async () => {
    const shown = await whatsNew(root, 'user', { now: ago(1), pending: true });
    await markSeen(root, 'user', shown.at);
    await expect(markSeen(root, 'user', shown.at)).rejects.toBeInstanceOf(NewsChangedError);
  });

  it('refuses a time that is not one, as an error of its own', async () => {
    const error = await markSeen(root, 'user', 'yesterday-ish').catch((caught) => caught);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(NewsChangedError);
    expect(error.message).toContain('not a date');
  });

  it('uses a time asked for instead of the record, listing every document as changed', async () => {
    await write('docs/notes.md', 'one', ago(10));
    await whatsNew(root, 'claude', { now: ago(1), mark: true });
    const news = await whatsNew(root, 'claude', { now: NOW, since: ago(12).toISOString() });
    expect(news.basis).toBe('time');
    expect(news.documents.items.map((document) => [document.name, document.change])).toEqual([['docs/notes.md', 'changed']]);
    await expect(whatsNew(root, 'claude', { since: 'last tuesday-ish' })).rejects.toThrow('not a date and time');
  });
});

describe('the plan section', () => {
  it('notices a direct edit of PLAN.md, whoever made it', async () => {
    await write('PLAN.md', '# Reports\n\n## Checkpoints\n\n- [ ] Reports export to CSV\n  - [ ] Write the CSV writer\n');
    await readPlanFile(root);
    await write('PLAN.md', '# Reports\n\n## Checkpoints\n\n- [ ] Reports export to CSV\n  - [x] Write the CSV writer\n');

    const news = await whatsNew(root, 'claude', { since: new Date(Date.now() - 60_000).toISOString() });

    expect(news.plan.items.map((change) => `${change.by} ${change.action} ${change.text}`)).toEqual(['file ticked Write the CSV writer']);
  });

  it('shows a direct edit once: in the report that noticed it, and not again after that report is marked', async () => {
    await write('PLAN.md', '# Reports\n\n## Checkpoints\n\n- [ ] Reports export to CSV\n  - [ ] Write the CSV writer\n');
    await readPlanFile(root);
    await write('PLAN.md', '# Reports\n\n## Checkpoints\n\n- [ ] Reports export to CSV\n  - [x] Write the CSV writer\n');

    const first = await whatsNew(root, 'claude', { since: new Date(Date.now() - 60_000).toISOString(), mark: true });
    const second = await whatsNew(root, 'claude');

    expect(first.plan.items).toHaveLength(1);
    expect(second.plan.items).toEqual([]);
  });

  it('leaves a change made after the time of the report for the next one', async () => {
    await writePlanLog(planChange('codex', 'Write the CSV writer', ago(1)), planChange('codex', 'Add the Export button', new Date(NOW.getTime() + 60_000)));
    expect((await whatsNew(root, 'claude', { now: NOW })).plan.items.map((change) => change.text)).toEqual(['Write the CSV writer']);
  });

  it('keeps the changes of readers that do not say who they are, and leaves out only a named reader\'s own', async () => {
    await writePlanLog(planChange('ai', 'Write the CSV writer', ago(2)), planChange('contextspace', 'Reports export to CSV', ago(1), 'ticked', 'checkpoint'));
    expect((await whatsNew(root, 'ai', { now: NOW })).plan.items).toHaveLength(2);
    expect((await whatsNew(root, 'contextspace', { now: NOW })).plan.items).toHaveLength(1);
  });
});

describe('what is left out', () => {
  it('lists documents and images the AIs leave, not the generated or ContextSpace files or a repository\'s own files', async () => {
    for (const file of ['AGENTS.md', 'CLAUDE.md', 'WORKSPACE.md', 'PLAN.md', 'contextspace-knowledge.md', 'contextspace-plan.md', 'contextspace-handoff.md', '.claude/skills/review/SKILL.md', '.agents/skills/review/SKILL.md', '.github/copilot-instructions.md', 'api/README.md', 'api/docs/design.md', 'contextspace-work.json', '.contextspace/notes.md']) {
      await write(file, 'generated', ago(1));
    }
    for (const file of ['notes.md', 'docs/spec.md', 'AGENTS.md.bak.txt', '.claude/notes/plan.md', 'sub/AGENTS.md']) await write(file, 'kept', ago(1));

    const names = (await whatsNew(root, 'user', { now: NOW })).documents.items.map((document) => document.name).sort();

    expect(names).toEqual(['.claude/notes/plan.md', 'AGENTS.md.bak.txt', 'docs/spec.md', 'notes.md', 'sub/AGENTS.md']);
  });

  it('does not walk a repository: its folder is left out of the document listing', async () => {
    await write('api/node_modules/pkg/README.md', 'x', ago(1));
    await write('api/docs/design.md', 'x', ago(1));
    await write('notes.md', 'x', ago(1));
    const news = await whatsNew(root, 'user', { now: NOW });
    expect(news.documents.items.map((document) => document.name)).toEqual(['notes.md']);
  });
});

describe('caps', () => {
  it('lists the newest ten of each section and counts the rest', async () => {
    for (let index = 0; index < 13; index++) {
      await write(`docs/doc-${index}.md`, 'x', ago(1 + index / 100));
      await commit(`Commit ${index}`, ago(1 + index / 100));
    }
    await writePlanLog(...Array.from({ length: 12 }, (_, index) => planChange('codex', `Step ${index}`, ago(10 - index / 10))));
    await knowledge(...Array.from({ length: 11 }, (_, index) => [day(index % 3), `Lesson ${index}`] as [string, string]));

    const news = await whatsNew(root, 'user', { now: NOW });

    expect(news.documents).toMatchObject({ more: 3 });
    expect(news.documents.items).toHaveLength(NEWS_LIMIT);
    expect(news.commits[0]).toMatchObject({ more: 3 });
    expect(news.commits[0]!.commits).toHaveLength(NEWS_LIMIT);
    expect(news.knowledge).toMatchObject({ more: 1 });
    // Oldest first, but the ten listed are the newest.
    expect(news.plan.more).toBe(2);
    expect(news.plan.items.map((change) => change.text)).toEqual(Array.from({ length: 10 }, (_, index) => `Step ${index + 2}`));
  });

  it('counts at most a hundred commits of a repository, and says so', async () => {
    await commit('Start', ago(3));
    const seconds = Math.floor(ago(2).getTime() / 1000);
    const stream = Array.from({ length: 105 }, (_, index) => [
      'commit refs/heads/main',
      `author Anna <a@example.com> ${seconds + index} +0000`, `committer Anna <a@example.com> ${seconds + index} +0000`, 'data 6', `bulk ${index % 10}`,
      ...(index === 0 ? ['from refs/heads/main^0'] : []), '',
    ].join('\n')).join('\n');
    await execa('git', ['fast-import', '--quiet'], { cwd: api, input: `${stream}\n` });
    expect((await execa('git', ['rev-list', '--count', 'HEAD'], { cwd: api })).stdout).toBe('106');

    const news = await whatsNew(root, 'user', { now: NOW });

    expect(news.commits[0]!.commits).toHaveLength(NEWS_LIMIT);
    expect(news.commits[0]).toMatchObject({ more: 90, moreAtLeast: true });
  });
});

describe('the commits section', () => {
  it('falls back to the time when the recorded commit is gone', async () => {
    await commit('Start the exporter', ago(9));
    await write('.contextspace/seen.json', JSON.stringify({ version: 1, readers: { claude: { at: ago(5).toISOString(), repos: { api: 'f'.repeat(40) }, knowledge: [], documents: [] } } }));
    await commit('Fix rounding in totals', ago(1));

    const news = await whatsNew(root, 'claude', { now: NOW });

    expect(news.commits[0]!.commits.map((entry) => entry.subject)).toEqual(['Fix rounding in totals']);
  });

  it('lists a repository that cannot be read with one line why, and still reports the others', async () => {
    const plain = path.join(root, 'web');
    await fs.mkdir(plain);
    await write('contextspace.json', JSON.stringify({ id: 'reports', name: 'Reports', branchName: 'reports', repos: [api, plain, path.join(root, 'gone')], assistants: [], workspacePath: root }));
    await commit('Fix rounding in totals', ago(1));

    const news = await whatsNew(root, 'user', { now: NOW });

    expect(news.commits.map((repo) => [repo.repo, repo.commits.length, repo.problem])).toEqual([
      ['api', 1, undefined], ['web', 0, 'This is not a git repository.'], ['gone', 0, 'The folder is missing.'],
    ]);
    expect(news.empty).toBe(false);
  });

  it('carries the Plan-Step trailers of a commit, read from its body, and nothing else of the body', async () => {
    const env = { GIT_AUTHOR_NAME: 'Anna', GIT_AUTHOR_EMAIL: 'a@example.com', GIT_COMMITTER_NAME: 'Anna', GIT_COMMITTER_EMAIL: 'a@example.com' };
    const make = async (args: string[]) => {
      await fs.writeFile(path.join(api, `file-${++counter}.txt`), 'x');
      await execa('git', ['add', '.'], { cwd: api, env });
      await execa('git', ['commit', '-q', ...args], { cwd: api, env });
    };
    await make(['-m', 'Plain commit']);
    await make(['-m', 'With trailer', '-m', 'Because.', '-m', 'Plan-Step: s7b273\nCo-Authored-By: A <a@b.c>']);
    await make(['-m', 'Separate paragraph', '-m', 'Plan-Step: c4ynjc', '-m', 'Co-Authored-By: A <a@b.c>']);

    const news = await whatsNew(root, 'user', { now: new Date() });
    const bySubject = Object.fromEntries(news.commits[0]!.commits.map((entry) => [entry.subject, entry]));
    expect(bySubject['With trailer']!.steps).toEqual(['s7b273']);
    expect('steps' in bySubject['Plain commit']!).toBe(false);
    expect('steps' in bySubject['Separate paragraph']!).toBe(false);
    expect(Object.keys(bySubject['With trailer']!).sort()).toEqual(['at', 'author', 'sha', 'steps', 'subject']);
  });

  it('has nothing to say about a repository without commits', async () => {
    expect((await whatsNew(root, 'user', { now: NOW })).commits).toEqual([{ repo: 'api', commits: [], more: 0 }]);
  });

  it('reports a manifest it cannot read as a problem, not a failure', async () => {
    await write('contextspace.json', '{ not json');
    await write('docs/notes.md', 'x', ago(1));
    const news = await whatsNew(root, 'user', { now: NOW });
    expect(news.problems).toContainEqual(expect.stringContaining('The list of repositories could not be read'));
    expect(news.documents.items).toHaveLength(1);
  });
});

describe('the seen record', () => {
  it('starts over from a first look when the file is damaged, and repairs it on the next mark', async () => {
    await write('.contextspace/seen.json', '{ nope');
    expect((await whatsNew(root, 'claude', { now: NOW, mark: true })).basis).toBe('first-look');
    expect((await readSeen()).readers.claude.at).toBe(NOW.toISOString());
  });

  it('reads a reader named like an object property as any other reader', async () => {
    expect((await whatsNew(root, 'constructor', { now: NOW, mark: true })).basis).toBe('first-look');
    expect((await whatsNew(root, 'constructor', { now: new Date(NOW.getTime() + 1000) })).basis).toBe('last-look');
  });

  it('ignores a record whose fields are not usable', async () => {
    await write('.contextspace/seen.json', JSON.stringify({ version: 1, readers: { claude: { at: 'never', repos: {} }, codex: { at: ago(2).toISOString(), repos: { api: '--output=x', web: 5 }, knowledge: [1, 'a'], documents: 'x' } } }));
    expect((await whatsNew(root, 'claude', { now: NOW })).basis).toBe('first-look');
    await whatsNew(root, 'gemini', { now: NOW, mark: true });
    expect((await readSeen()).readers.codex).toEqual({ at: ago(2).toISOString(), repos: {}, knowledge: ['a'], documents: [] });
  });

  it('keeps the other readers when one marks, and only the most recent twenty', async () => {
    for (let index = 0; index < 22; index++) await whatsNew(root, `reader-${index}`, { now: ago(30 - index), mark: true });
    const readers = Object.keys((await readSeen()).readers);
    expect(readers).toHaveLength(20);
    expect(readers).toContain('reader-21');
    expect(readers).not.toContain('reader-0');
  });

  it('holds the pending lists of only the most recent twenty readers', async () => {
    for (let index = 0; index < 22; index++) await whatsNew(root, `reader-${index}`, { now: ago(30 - index), pending: true });
    const pending = Object.keys((await readSeen()).pending);
    expect(pending).toHaveLength(20);
    expect(pending).toContain('reader-21');
    expect(pending).not.toContain('reader-0');
  });

  it('keeps every reader when several mark at once', async () => {
    const readers = ['claude', 'codex', 'gemini', 'user'];
    await Promise.all(readers.map((reader) => whatsNew(root, reader, { now: ago(2), pending: true })));
    await Promise.all(readers.map((reader) => markSeen(root, reader, ago(2))));
    const seen = await readSeen();
    expect(Object.keys(seen.readers).sort()).toEqual(readers);
    expect(seen.pending).toEqual({});
  });

  it('never reads or writes the record through a link', async () => {
    const outside = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'whats-new-outside-')));
    try {
      await fs.symlink(outside, path.join(root, '.contextspace'), process.platform === 'win32' ? 'junction' : 'dir');
      await expect(whatsNew(root, 'claude', { now: NOW, mark: true })).rejects.toThrow('Linked path');
      await expect(whatsNew(root, 'claude', { now: NOW, pending: true })).rejects.toThrow('Linked path');
      await expect(markSeen(root, 'claude', NOW)).rejects.toThrow('Linked path');
      expect(await fs.readdir(outside)).toEqual([]);
    } finally {
      await fs.rm(outside, { recursive: true, force: true });
    }
  });
});

describe('reader names', () => {
  it('keeps a short lower case name and refuses what could not be a key', () => {
    expect(newsReaderName(' Claude ')).toBe('claude');
    expect(newsReaderName('Claude Code')).toBe('claude-code');
    for (const name of ['', '__proto__', '../x', 'a/b', 'x'.repeat(41)]) expect(() => newsReaderName(name)).toThrow('not a name to read as');
  });
});

describe('the commits the Board draws', () => {
  it('are the last three days whatever the reader has seen, and marking the news seen takes none away', async () => {
    await commit('Too old', ago(24 * 5));
    await commit('Before the look', ago(30));
    const first = await whatsNew(root, 'user', { now: NOW, mark: true });
    expect(first.commits[0]!.commits).toHaveLength(1);
    const recent = await recentCommits(root, { now: NOW });
    expect(recent.commits[0]!.commits.map((c) => c.subject)).toEqual(['Before the look']);
    // after the look the news has no commits, the Board's list still has them, and a later one is added to them
    await commit('After the look', ago(1));
    const again = await recentCommits(root, { now: NOW });
    expect(again.commits[0]!.commits.map((c) => c.subject)).toEqual(['After the look', 'Before the look']);
    expect((await whatsNew(root, 'user', { now: NOW })).commits[0]!.commits.map((c) => c.subject)).toEqual(['After the look']);
    expect(await readSeen()).toMatchObject({ readers: { user: { at: NOW.toISOString() } } });
  });

  it('reads and records nothing', async () => {
    await commit('A commit', ago(2));
    await recentCommits(root, { now: NOW });
    await expect(fs.access(seenFile())).rejects.toThrow();
  });

  it('includes firstBodyLine, fileCount and pushed on recentCommits without altering whatsNew, and supports up to 50 commits', async () => {
    const commitEnv = (hoursAgo: number) => {
      const date = ago(hoursAgo).toISOString().replace(/\.\d{3}Z$/, 'Z');
      return { GIT_AUTHOR_NAME: 'Anna', GIT_AUTHOR_EMAIL: 'a@example.com', GIT_AUTHOR_DATE: date, GIT_COMMITTER_NAME: 'Anna', GIT_COMMITTER_EMAIL: 'a@example.com', GIT_COMMITTER_DATE: date };
    };
    await fs.writeFile(path.join(api, 'alpha.ts'), 'export const a = 1;\n');
    await fs.writeFile(path.join(api, 'beta.ts'), 'export const b = 2;\n');
    await execa('git', ['add', 'alpha.ts', 'beta.ts'], { cwd: api, env: commitEnv(3) });
    await execa('git', ['commit', '-m', 'Add two files', '-m', '\nFirst body paragraph.\nSecond line.'], { cwd: api, env: commitEnv(3) });

    const bare = path.join(root, 'remote.git');
    await execa('git', ['init', '--bare', bare], { cwd: root });
    await execa('git', ['remote', 'add', 'origin', bare], { cwd: api });
    await execa('git', ['push', 'origin', 'HEAD'], { cwd: api });

    await fs.writeFile(path.join(api, 'gamma.ts'), 'export const c = 3;\n');
    await execa('git', ['add', 'gamma.ts'], { cwd: api, env: commitEnv(2) });
    await execa('git', ['commit', '-m', 'No body local commit'], { cwd: api, env: commitEnv(2) });
    await execa('git', ['commit', '--allow-empty', '-m', 'Empty local commit'], { cwd: api, env: commitEnv(1) });

    const recent = await recentCommits(root, { now: NOW });
    expect(recent.commits[0]!.commits).toEqual([
      {
        sha: expect.stringMatching(/^[0-9a-f]{7,}$/),
        subject: 'Empty local commit',
        author: 'Anna',
        at: ago(1).toISOString(),
        fileCount: 0,
        pushed: false,
      },
      {
        sha: expect.stringMatching(/^[0-9a-f]{7,}$/),
        subject: 'No body local commit',
        author: 'Anna',
        at: ago(2).toISOString(),
        fileCount: 1,
        pushed: false,
      },
      {
        sha: expect.stringMatching(/^[0-9a-f]{7,}$/),
        subject: 'Add two files',
        author: 'Anna',
        at: ago(3).toISOString(),
        firstBodyLine: 'First body paragraph.',
        fileCount: 2,
        pushed: true,
      },
    ]);

    const news = await whatsNew(root, 'user', { now: NOW });
    expect(news.commits[0]!.commits[0]).not.toHaveProperty('fileCount');
    expect(news.commits[0]!.commits[2]).not.toHaveProperty('firstBodyLine');

    for (let i = 0; i < 15; i += 1) {
      await commit(`Batch commit ${i + 1}`, ago(1));
    }
    const batch = await recentCommits(root, { now: NOW });
    expect(batch.commits[0]!.commits).toHaveLength(18);
  });
});

describe('incoming commits on remote-tracking refs', () => {
  const setupIncomingRemote = async () => {
    const ext = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'whats-new-remote-')));
    const bare = path.join(ext, 'remote.git');
    await execa('git', ['init', '--bare', '-b', 'main', bare]);
    const azureUrl = 'https://dev.azure.com/org/proj/_git/api';
    await execa('git', ['config', 'user.name', 'Anna'], { cwd: api });
    await execa('git', ['config', 'user.email', 'a@example.com'], { cwd: api });
    await execa('git', ['config', `url.${bare}.insteadOf`, azureUrl], { cwd: api });
    await execa('git', ['remote', 'add', 'origin', azureUrl], { cwd: api });

    await commit('Initial local', ago(10), 'Anna');
    await execa('git', ['push', '-u', 'origin', 'main'], { cwd: api });
    await whatsNew(root, 'user', { mark: true, now: ago(9) });

    const maria = path.join(ext, 'maria');
    await execa('git', ['clone', bare, maria]);
    await execa('git', ['config', 'user.name', 'Maria'], { cwd: maria });
    await execa('git', ['config', 'user.email', 'maria@example.com'], { cwd: maria });

    const mariaEnv = (hoursAgo: number) => {
      const date = ago(hoursAgo).toISOString().replace(/\.\d{3}Z$/, 'Z');
      return {
        GIT_AUTHOR_NAME: 'Maria',
        GIT_AUTHOR_EMAIL: 'maria@example.com',
        GIT_AUTHOR_DATE: date,
        GIT_COMMITTER_NAME: 'Maria',
        GIT_COMMITTER_EMAIL: 'maria@example.com',
        GIT_COMMITTER_DATE: date,
      };
    };

    const commitAsMaria = async (subject: string, hoursAgo: number) => {
      await fs.writeFile(path.join(maria, `${subject.replace(/\W+/g, '_')}.txt`), subject);
      const env = mariaEnv(hoursAgo);
      await execa('git', ['add', '.'], { cwd: maria, env });
      await execa('git', ['commit', '-m', subject], { cwd: maria, env });
      return (await execa('git', ['rev-parse', '--short=7', 'HEAD'], { cwd: maria })).stdout.trim();
    };

    return { ext, azureUrl, maria, mariaEnv, commitAsMaria };
  };

  it('groups unseen incoming commits by author and host without fetching, preserves unseen commits across pending markSeen, and clears on pull', async () => {
    const { ext, azureUrl, maria, commitAsMaria } = await setupIncomingRemote();
    try {
      await commitAsMaria('First incoming change', 4);
      const secondShort = await commitAsMaria('Second incoming change', 2);
      await execa('git', ['push', 'origin', 'main'], { cwd: maria });
      await execa('git', ['fetch', 'origin'], { cwd: api });

      const first = await whatsNew(root, 'user', { pending: true, now: ago(1) });
      expect(first.empty).toBe(false);
      expect(first.incoming).toEqual([{
        repo: 'api',
        host: { kind: 'azure', name: 'Azure DevOps' },
        groups: [{
          author: 'Maria',
          count: 2,
          newestSha: secondShort,
          newestAt: ago(2).toISOString(),
          subject: 'Second incoming change',
        }],
      }]);

      // Maria pushes a 3rd commit and it gets fetched BEFORE markSeen is called: pending promotes snapshot 1's tracking SHA
      const thirdShort = await commitAsMaria('Third incoming commit', 0.5);
      await execa('git', ['push', 'origin', 'main'], { cwd: maria });
      await execa('git', ['fetch', 'origin'], { cwd: api });

      await markSeen(root, 'user', first.at);

      const next = await whatsNew(root, 'user', { pending: true, now: NOW });
      expect(next.empty).toBe(false);
      expect(next.incoming).toEqual([{
        repo: 'api',
        host: { kind: 'azure', name: 'Azure DevOps' },
        groups: [{
          author: 'Maria',
          count: 1,
          newestSha: thirdShort,
          newestAt: ago(0.5).toISOString(),
          subject: 'Third incoming commit',
        }],
      }]);

      await markSeen(root, 'user', next.at);

      // Even if a 4th commit exists on an unreachable remote, whatsNew never fetches and stays instant/empty
      await commitAsMaria('Fourth unfetched commit', 0.2);
      await execa('git', ['push', 'origin', 'main'], { cwd: maria });
      await execa('git', ['remote', 'set-url', 'origin', 'https://127.0.0.1:1/never-fetched.git'], { cwd: api });
      const quiet = await whatsNew(root, 'user', { now: NOW });
      expect(quiet.incoming).toEqual([]);
      expect(quiet.empty).toBe(true);

      // Pulling brings commits into HEAD; seen incoming commits do not return as new commits
      await execa('git', ['remote', 'set-url', 'origin', azureUrl], { cwd: api });
      await execa('git', ['merge', '--ff-only', 'origin/main'], { cwd: api });
      const afterPull = await whatsNew(root, 'user', { now: NOW });
      expect(afterPull.incoming).toEqual([]);
      expect(afterPull.commits).toEqual([{ repo: 'api', commits: [], more: 0 }]);
      expect(afterPull.empty).toBe(true);
    } finally {
      await fs.rm(ext, { recursive: true, force: true });
    }
  });

  it('does not re-report seen incoming commits after pulling by merge', async () => {
    const { ext, maria, commitAsMaria } = await setupIncomingRemote();
    try {
      await commit('Anna local commit', ago(5), 'Anna');
      await commitAsMaria('Maria merge change 1', 4);
      await commitAsMaria('Maria merge change 2', 3);
      await execa('git', ['push', 'origin', 'main'], { cwd: maria });
      await execa('git', ['fetch', 'origin'], { cwd: api });

      const seenReport = await whatsNew(root, 'user', { pending: true, now: ago(2) });
      expect(seenReport.incoming?.[0]?.groups[0]?.count).toBe(2);
      await markSeen(root, 'user', seenReport.at);

      await execa('git', ['merge', '--no-edit', 'origin/main'], { cwd: api });
      const afterMerge = await whatsNew(root, 'user', { now: NOW });
      expect(afterMerge.incoming).toEqual([]);
      const commitSubjects = afterMerge.commits[0]!.commits.map((c) => c.subject);
      expect(commitSubjects).not.toContain('Maria merge change 1');
      expect(commitSubjects).not.toContain('Maria merge change 2');
      expect(commitSubjects).toEqual([expect.stringMatching(/^Merge /)]);
    } finally {
      await fs.rm(ext, { recursive: true, force: true });
    }
  });

  it('does not re-report seen incoming commits after rebasing local commits onto them', async () => {
    const { ext, maria, commitAsMaria } = await setupIncomingRemote();
    try {
      await commit('Anna local work', ago(5), 'Anna');
      await commitAsMaria('Maria rebase target 1', 4);
      await commitAsMaria('Maria rebase target 2', 3);
      await execa('git', ['push', 'origin', 'main'], { cwd: maria });
      await execa('git', ['fetch', 'origin'], { cwd: api });

      const seenReport = await whatsNew(root, 'user', { pending: true, now: ago(2) });
      expect(seenReport.incoming?.[0]?.groups[0]?.count).toBe(2);
      await markSeen(root, 'user', seenReport.at);

      await execa('git', ['rebase', 'origin/main'], { cwd: api });
      const afterRebase = await whatsNew(root, 'user', { now: NOW });
      expect(afterRebase.incoming).toEqual([]);
      expect(afterRebase.commits[0]!.commits.map((c) => c.subject)).toEqual(['Anna local work']);
    } finally {
      await fs.rm(ext, { recursive: true, force: true });
    }
  });

  it('reports only the amended commit after a remote force-push instead of re-reporting already-seen commits', async () => {
    const { ext, maria, mariaEnv, commitAsMaria } = await setupIncomingRemote();
    try {
      await commitAsMaria('Maria C1', 4);
      await commitAsMaria('Maria C2', 3);
      await execa('git', ['push', 'origin', 'main'], { cwd: maria });
      await execa('git', ['fetch', 'origin'], { cwd: api });

      const rep1 = await whatsNew(root, 'user', { pending: true, now: ago(2) });
      expect(rep1.incoming?.[0]?.groups[0]?.count).toBe(2);
      await markSeen(root, 'user', rep1.at);

      // Maria amends C2 -> C2' and force-pushes; C1 was already seen and must not be counted again
      await fs.writeFile(path.join(maria, 'Maria_C2.txt'), 'Maria C2 amended content');
      const amendEnv = mariaEnv(1);
      await execa('git', ['add', '.'], { cwd: maria, env: amendEnv });
      await execa('git', ['commit', '--amend', '-m', 'Maria C2 amended'], { cwd: maria, env: amendEnv });
      const amendedShort = (await execa('git', ['rev-parse', '--short=7', 'HEAD'], { cwd: maria })).stdout.trim();
      await execa('git', ['push', '--force', 'origin', 'main'], { cwd: maria });
      await execa('git', ['fetch', 'origin'], { cwd: api });

      const rep2 = await whatsNew(root, 'user', { now: NOW });
      expect(rep2.incoming).toEqual([{
        repo: 'api',
        host: { kind: 'azure', name: 'Azure DevOps' },
        groups: [{
          author: 'Maria',
          count: 1,
          newestSha: amendedShort,
          newestAt: ago(1).toISOString(),
          subject: 'Maria C2 amended',
        }],
      }]);
    } finally {
      await fs.rm(ext, { recursive: true, force: true });
    }
  });

  it('ignores pre-existing incoming commits older than the window on a first look and after upgrading pre-OP2 seen state', async () => {
    const ext = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'whats-new-old-incoming-')));
    try {
      const bare = path.join(ext, 'remote.git');
      await execa('git', ['init', '--bare', '-b', 'main', bare]);
      const azureUrl = 'https://dev.azure.com/org/proj/_git/api';
      await execa('git', ['config', 'user.name', 'Anna'], { cwd: api });
      await execa('git', ['config', 'user.email', 'a@example.com'], { cwd: api });
      await execa('git', ['config', `url.${bare}.insteadOf`, azureUrl], { cwd: api });
      await execa('git', ['remote', 'add', 'origin', azureUrl], { cwd: api });

      const initialHead = await commit('Initial local commit', ago(24 * 25), 'Anna');
      await execa('git', ['push', '-u', 'origin', 'main'], { cwd: api });

      const maria = path.join(ext, 'maria');
      await execa('git', ['clone', bare, maria]);
      await execa('git', ['config', 'user.name', 'Maria'], { cwd: maria });
      await execa('git', ['config', 'user.email', 'maria@example.com'], { cwd: maria });

      const commitAt = async (subject: string, hoursAgo: number) => {
        await fs.writeFile(path.join(maria, `${subject.replace(/\W+/g, '_')}.txt`), subject);
        const date = ago(hoursAgo).toISOString().replace(/\.\d{3}Z$/, 'Z');
        const env = {
          GIT_AUTHOR_NAME: 'Maria',
          GIT_AUTHOR_EMAIL: 'maria@example.com',
          GIT_AUTHOR_DATE: date,
          GIT_COMMITTER_NAME: 'Maria',
          GIT_COMMITTER_EMAIL: 'maria@example.com',
          GIT_COMMITTER_DATE: date,
        };
        await execa('git', ['add', '.'], { cwd: maria, env });
        await execa('git', ['commit', '-m', subject], { cwd: maria, env });
        return (await execa('git', ['rev-parse', '--short=7', 'HEAD'], { cwd: maria })).stdout.trim();
      };

      await commitAt('20-day-old upstream commit', 24 * 20);
      await execa('git', ['push', 'origin', 'main'], { cwd: maria });
      await execa('git', ['fetch', 'origin'], { cwd: api });

      // 1. First look (no seen.json): defaults to 3-day window, so 20-day-old incoming is not reported as new
      const firstLook = await whatsNew(root, 'user', { now: NOW });
      expect(firstLook.basis).toBe('first-look');
      expect(firstLook.incoming).toEqual([]);

      // 2. Upgraded pre-OP2 seen.json (has repos map, lacks incoming tracking field)
      await write('.contextspace/seen.json', JSON.stringify({
        version: 1,
        readers: {
          user: {
            at: ago(2).toISOString(),
            repos: { api: initialHead },
            knowledge: [],
            documents: [],
          },
        },
      }));
      const afterUpgrade = await whatsNew(root, 'user', { now: NOW });
      expect(afterUpgrade.basis).toBe('last-look');
      expect(afterUpgrade.incoming).toEqual([]);

      // 3. A genuinely new incoming commit after `from` is still reported without the 20-day-old one
      const recentShort = await commitAt('Fresh incoming commit', 1);
      await execa('git', ['push', 'origin', 'main'], { cwd: maria });
      await execa('git', ['fetch', 'origin'], { cwd: api });

      const withFresh = await whatsNew(root, 'user', { now: NOW });
      expect(withFresh.incoming).toEqual([{
        repo: 'api',
        host: { kind: 'azure', name: 'Azure DevOps' },
        groups: [{
          author: 'Maria',
          count: 1,
          newestSha: recentShort,
          newestAt: ago(1).toISOString(),
          subject: 'Fresh incoming commit',
        }],
      }]);
    } finally {
      await fs.rm(ext, { recursive: true, force: true });
    }
  });

  it('tracks commit notes in whatsNew and seen.json without losing notes added during a pending report', async () => {
    vi.useFakeTimers();
    try {
      const sha = await commit('Fix merge edge case', ago(60));
      await write('.contextspace/seen.json', JSON.stringify({
        version: 1,
        readers: {},
        pending: {},
      }));

      vi.setSystemTime(ago(20));
      const oldNote = await addCommitNote(root, {
        commit: sha.slice(0, 7),
        text: 'Pre-upgrade note\nShould stay unseen after upgrade.',
      });

      // Simulate upgraded pre-CN1 seen record (no `notes` field): existing note before seen.at stays unseen.
      await write('.contextspace/seen.json', JSON.stringify({
        version: 1,
        readers: {
          user: { at: ago(15).toISOString(), repos: { api: sha }, knowledge: [], documents: [] },
        },
        pending: {},
      }));
      const upgraded = await whatsNew(root, 'user', { now: ago(10) });
      expect(upgraded.notes?.items).toEqual([]);
      expect(upgraded.empty).toBe(true);

      // A new note arrives at t = -8h. A pending report sees it...
      vi.setSystemTime(ago(8));
      const n1 = await addCommitNote(root, {
        commit: sha.slice(0, 7),
        text: 'Merge conflict in boardRows.ts — kept both\nCheck both branches.',
        by: 'claude',
      });
      const pendingReport = await whatsNew(root, 'user', { now: ago(5), pending: true });
      expect(pendingReport.empty).toBe(false);
      expect(pendingReport.notes?.items.map((n) => n.id)).toEqual([n1.note.id]);

      // ...and BEFORE the user marks it seen, a second note n2 lands at t = -3h!
      vi.setSystemTime(ago(3));
      const n2 = await addCommitNote(root, {
        commit: sha,
        text: 'Follow-up finding on rebase',
      });

      await markSeen(root, 'user', pendingReport.at);
      const afterSeen = await whatsNew(root, 'user', { now: NOW, mark: true });
      expect(afterSeen.notes?.items.map((n) => n.id)).toEqual([n2.note.id]);
      expect(afterSeen.notes?.items.map((n) => n.id)).not.toContain(n1.note.id);
      expect(afterSeen.notes?.items.map((n) => n.id)).not.toContain(oldNote.note.id);

      // Once marked seen, it does not reappear.
      const quiet = await whatsNew(root, 'user', { now: new Date(NOW.getTime() + 60_000) });
      expect(quiet.notes?.items).toEqual([]);
      expect(quiet.empty).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('answer freshness', () => {
  it('reports new broken copies once, and again after a fix or another break, preserving a pending snapshot', async () => {
    const answer = '# How?\n\n## Part\n\n```ts api/a.ts:1\none\n```\n\n```ts api/b.ts:1\ntwo\n```\n';
    await write('api/a.ts', 'one\n');
    await write('api/b.ts', 'two\n');
    await write('explain/how.md', answer, ago(2));
    await whatsNew(root, 'user', { now: ago(1), mark: true });
    await write('api/a.ts', 'changed\n');
    const first = await whatsNew(root, 'user', { now: NOW, pending: true });
    expect(first.answers?.items).toMatchObject([{ path: 'explain/how.md', change: 'out-of-date', copies: 1 }]);
    expect(first.documents.items.some((item) => item.name === 'explain/how.md')).toBe(false);
    await write('api/b.ts', 'changed\n');
    await markSeen(root, 'user', first.at);
    expect((await whatsNew(root, 'user', { now: NOW, mark: true })).answers?.items).toMatchObject([{ copies: 2 }]);
    expect((await whatsNew(root, 'user', { now: NOW })).answers?.items).toEqual([]);
    await write('api/a.ts', 'one\n');
    await write('api/b.ts', 'two\n');
    await whatsNew(root, 'user', { now: NOW, mark: true });
    await write('api/a.ts', 'changed\n');
    expect((await whatsNew(root, 'user', { now: NOW })).answers?.items).toMatchObject([{ copies: 1 }]);
  });
});


describe('answer files in news', () => {
  it('replaces document lines with new and updated answer lines and prints Answers', async () => {
    await whatsNew(root, 'user', { now: ago(2), mark: true });
    await write('explain/new.md', '# How?\n', ago(1));
    const added = await whatsNew(root, 'user', { now: NOW, mark: true });
    expect(added.answers?.items).toMatchObject([{ path: 'explain/new.md', question: 'How?', change: 'added' }]);
    expect(added.documents.items).toEqual([]);
    expect(renderNews(added, NOW)).toContain('Answers\n  New answer: How?');
    await write('explain/new.md', '# How again?\n', new Date(NOW.getTime() + 1000));
    const updated = await whatsNew(root, 'user', { now: new Date(NOW.getTime() + 2000) });
    expect(updated.answers?.items).toMatchObject([{ question: 'How again?', change: 'changed' }]);
    expect(renderNews(updated, NOW)).toContain('Answer updated: How again?');
  });
});

it('does not forget a broken copy while it cannot be checked', async () => {
  await write('explain/how.md', '# How?\n\n```ts api/a.ts:1\none\n```\n', ago(2));
  await write('api/a.ts', 'changed\n');
  await whatsNew(root, 'user', { now: ago(1), mark: true });
  await write('api/a.ts', '\0binary');
  expect((await whatsNew(root, 'user', { now: NOW, mark: true })).answers?.items).toEqual([]);
  await write('api/a.ts', 'changed\n');
  expect((await whatsNew(root, 'user', { now: NOW })).answers?.items).toEqual([]);
});

it('caps answer news and the saved snapshot', async () => {
  await whatsNew(root, 'user', { now: ago(2), mark: true });
  await Promise.all(Array.from({ length: 201 }, (_, i) => write(`explain/q${String(i).padStart(3, '0')}.md`, `# Question ${i}?\n`, ago(1))));
  const report = await whatsNew(root, 'user', { now: NOW, mark: true });
  expect(report.answers?.items).toHaveLength(NEWS_LIMIT);
  expect(report.answers?.more).toBe(190);
  expect((await readSeen()).readers.user.answers).toHaveLength(201); // The omitted file is retained as unavailable.
});

it('retains unavailable answer state and the unreported update through a mark', async () => {
  const answer = '# How?\n\n```ts api/a.ts:1\none\n```\n';
  await write('api/a.ts', 'changed\n');
  await write('explain/how.md', answer, ago(4));
  await whatsNew(root, 'user', { now: ago(3), mark: true });
  await write('explain/how.md', 'x'.repeat(1024 * 1024 + 1), ago(2));
  await whatsNew(root, 'user', { now: ago(1), mark: true });
  await write('explain/how.md', answer, ago(2));
  expect((await whatsNew(root, 'user', { now: NOW })).answers?.items).toMatchObject([{ change: 'changed' }]);
  await whatsNew(root, 'user', { now: NOW, mark: true });
  await write('explain/how.md', 'x'.repeat(1024 * 1024 + 1), ago(2));
  await whatsNew(root, 'user', { now: NOW, mark: true });
  await write('explain/how.md', answer, ago(2));
  expect((await whatsNew(root, 'user', { now: NOW })).answers?.items).toEqual([]);
});

it('notices a second break after an unmarked empty repair report', async () => {
  await write('explain/how.md', '# How?\n\n```ts api/a.ts:1\none\n```\n', ago(4));
  await write('api/a.ts', 'changed\n');
  await whatsNew(root, 'user', { now: ago(3), mark: true });
  await write('api/a.ts', 'one\n');
  expect((await whatsNew(root, 'user', { now: ago(2), pending: true })).answers?.items).toEqual([]);
  await write('api/a.ts', 'changed\n');
  expect((await whatsNew(root, 'user', { now: NOW })).answers?.items).toMatchObject([{ change: 'out-of-date' }]);
});

it('does not announce old broken answers when upgrading a pre-E3 record', async () => {
  await write('explain/how.md', '# How?\n\n```ts api/a.ts:1\none\n```\n', ago(4));
  await write('api/a.ts', 'changed\n');
  await write('.contextspace/seen.json', JSON.stringify({ version: 1, readers: { user: { at: ago(2).toISOString(), repos: {}, knowledge: [], documents: ['explain/how.md'] } }, pending: {} }));
  expect((await whatsNew(root, 'user', { now: ago(1), pending: true })).answers?.items).toEqual([]);
  await write('api/a.ts', 'one\n');
  await whatsNew(root, 'user', { now: NOW, pending: true });
  await write('api/a.ts', 'changed\n');
  expect((await whatsNew(root, 'user', { now: NOW })).answers?.items).toMatchObject([{ change: 'out-of-date' }]);
});

it('caps answer lists when reading both reader and pending records', async () => {
  const answers = Array.from({ length: 520 }, (_, i) => ({ path: `explain/${i}.md`, broken: ['copy'] }));
  const record = { at: ago(2).toISOString(), repos: {}, knowledge: [], documents: [], answers };
  await write('.contextspace/seen.json', JSON.stringify({ version: 1, readers: { user: record, other: record }, pending: { other: record } }));
  await whatsNew(root, 'user', { now: NOW, pending: true });
  const seen = await readSeen();
  expect(seen.readers.other.answers).toHaveLength(500);
  expect(seen.pending.other.answers).toHaveLength(500);
});
