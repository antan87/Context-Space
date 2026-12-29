import { expect, it } from 'vitest';
import type { ConversationEntry } from '../../../../src/agent/conversation-types.js';
import { chatFileUrl, fileSizeText, madeFiles, pastedFiles } from './chatFiles.js';

const step = (id: string, paths: string[], tool = 'edit', status: 'completed' | 'failed' = 'completed'): ConversationEntry =>
  ({ kind: 'activity', id, title: id, status, paths, tool });
const user: ConversationEntry = { kind: 'user', text: 'Next' };

it('shows pages and pictures once, under the last step of the turn that wrote them', () => {
  const entries = [
    user,
    step('a', ['/ws/report.html', '/ws/src/app.ts', '/ws/AGENTS.md']),
    step('b', ['/ws/out/chart.PNG', '/ws/report.html']),
    user,
    step('c', ['report.html']),
  ];
  expect([...madeFiles(entries, '/ws')]).toEqual([
    [2, [{ path: 'report.html', name: 'report.html', kind: 'page', entry: 2 }, { path: 'out/chart.PNG', name: 'chart.PNG', kind: 'picture', entry: 2 }]],
    // The file holds only its newest version, so only the newest card runs it.
    [4, [{ path: 'report.html', name: 'report.html', kind: 'page', entry: 4, live: true }]],
  ]);
});

it('leaves out a picture the reply shows itself, in that turn only', () => {
  const entries: ConversationEntry[] = [
    step('a', ['/ws/my chart.png', '/ws/other.png']), { kind: 'agent', text: 'Done.\n\n![Chart](my%20chart.png) and [other](other.png)' },
    user, step('b', ['/ws/my chart.png']),
  ];
  expect([...madeFiles(entries, '/ws')].map(([index, files]) => [index, files.map((file) => file.path)])).toEqual([[0, ['other.png']], [3, ['my chart.png']]]);
});

it('keeps the card of a picture the reply only writes as code', () => {
  for (const text of ['Use `![Chart](chart.png)` here', '```md\n![Chart](chart.png)\n```', '~~~\n![Chart](chart.png)', 'Use ``![Chart](chart.png)`` here']) {
    expect(madeFiles([step('a', ['/ws/chart.png']), { kind: 'agent', text }], '/ws').size).toBe(1);
  }
  const shown = '```\ncode\n```\n\nUse `code`: ![Chart](chart.png) and `more`';
  expect(madeFiles([step('a', ['/ws/chart.png']), { kind: 'agent', text: shown }], '/ws').size).toBe(0);
});

it('shows a document written for the person, and not Markdown in a repository or for the AI', () => {
  const entries = [step('a', ['/ws/explain/sign-in.md', '/ws/docs/.draft.md', '/ws/app/README.md', '/ws/app/design/page.html', '/ws/AGENTS.md', '/ws/PLAN.md', '/ws/.claude/skills/x/SKILL.md'])];
  expect(madeFiles(entries, '/ws', ['/home/me/code/app']).get(0)).toEqual([
    { path: 'explain/sign-in.md', name: 'sign-in.md', kind: 'document', entry: 0 },
    { path: 'app/design/page.html', name: 'page.html', kind: 'page', repo: 'app', entry: 0, live: true },
  ]);
});

it('shows a picture or page the reply links to, under the reply', () => {
  const entries: ConversationEntry[] = [
    step('a', ['/ws/report.html']),
    { kind: 'agent', text: 'See [the shot](shots/after.png), [the report](report.html), [the code](src/app.ts), [a site](https://example.com/a.png) and `[no](no.png)`.' },
  ];
  expect([...madeFiles(entries, '/ws')]).toEqual([
    [0, [{ path: 'report.html', name: 'report.html', kind: 'page', entry: 0, live: true }]],
    [1, [{ path: 'shots/after.png', name: 'after.png', kind: 'picture', entry: 1, named: true }]],
  ]);
});

it('gives a page that replies only link to one card, at the newest of them', () => {
  const link: ConversationEntry = { kind: 'agent', text: 'See [the report](report.html).' };
  expect([...madeFiles([user, link, step('a', [], 'execute'), link], '/ws').keys()]).toEqual([3]);
  expect([...madeFiles([user, link, user, link], '/ws')]).toEqual([
    [3, [{ path: 'report.html', name: 'report.html', kind: 'page', entry: 3, live: true, named: true }]],
  ]);
});

it('reads every way a reply writes the address of a file', () => {
  for (const [address, path] of [['<report (1).html>', 'report (1).html'], ['<report.html>', 'report.html'], ['my%20report.html', 'my report.html'], ['report(1).html', 'report(1).html']]) {
    expect(madeFiles([{ kind: 'agent', text: `See [the report](${address}).` }], '/ws').get(0)?.[0]?.path).toBe(path);
  }
});

it('shows a picture a command made, once the agent looked at it and names it', () => {
  const made = [user, step('a', [], 'execute'), step('b', ['/ws/out/chart.png', '/ws/other.png', '/ws/icon.svg'], 'read')];
  const reply = (text: string): ConversationEntry => ({ kind: 'agent', text });
  expect([...madeFiles([...made, reply('I created `chart.png`. The image is above; icon.svg is as it was.')], '/ws')]).toEqual([
    [3, [{ path: 'out/chart.png', name: 'chart.png', kind: 'picture', entry: 3 }]],
  ]);
  // Looked at for its own work, part of another name, from an earlier turn, shown by the reply, or gone again.
  for (const entries of [
    made,
    [...made, reply('Both look right: see my-chart.png and chart.png2')],
    [...made, user, reply('chart.png is done')],
    [...made, reply('Here is chart.png: ![Chart](out/chart.png)')],
    [...made, step('c', ['/ws/out/chart.png'], 'delete'), reply('I removed chart.png')],
  ]) expect(madeFiles(entries, '/ws').size).toBe(0);
});

it('leaves out files that were read, failed, deleted again or are outside the workspace', () => {
  const entries = [step('a', ['/ws/a.html'], 'read'), step('b', ['/ws/b.html'], 'edit', 'failed'), step('c', ['/other/c.html', '/ws/../d.html']),
    step('d', ['/ws/e.html']), step('e', ['/ws/e.html'], 'delete')];
  expect(madeFiles(entries, '/ws').size).toBe(0);
});

it('takes files from a paste, but the words when an Office app adds a picture of them', () => {
  const file = new File(['x'], 'image.png');
  const clipboard = (data: Record<string, string>) => ({ files: [file] as unknown as FileList, getData: (type: string) => data[type] ?? '' });
  expect(pastedFiles(clipboard({}))).toEqual([file]);
  expect(pastedFiles(clipboard({ 'text/html': '<img src="a.png">' }))).toEqual([file]);
  expect(pastedFiles(clipboard({ 'text/plain': 'image.png' }))).toEqual([file]);
  expect(pastedFiles(clipboard({ 'text/plain': 'A1\tB1', 'text/html': '<table></table>' }))).toEqual([]);
});

it('writes sizes and addresses a person and a browser can read', () => {
  expect([12, 1536, 1024 * 1023, 5 * 1024 * 1024].map(fileSizeText)).toEqual(['12 B', '2 KB', '1.0 MB', '5.0 MB']);
  expect(chatFileUrl('demo', { id: 'abc', name: 'a b#1?.png' })).toContain('/api/workspace/demo/conversation/files/abc/a%20b%231%3F.png');
});
