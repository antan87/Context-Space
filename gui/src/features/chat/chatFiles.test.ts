import { expect, it } from 'vitest';
import type { ConversationEntry } from '../../../../src/agent/conversation-types.js';
import { chatFileUrl, fileSizeText, madeFiles, pastedFiles } from './chatFiles.js';

const step = (id: string, paths: string[], tool = 'edit', status: 'completed' | 'failed' = 'completed'): ConversationEntry =>
  ({ kind: 'activity', id, title: id, status, paths, tool });
const user: ConversationEntry = { kind: 'user', text: 'Next' };

it('shows pages and pictures once, under the last step of the turn that wrote them', () => {
  const entries = [
    user,
    step('a', ['/ws/report.html', '/ws/src/app.ts', '/ws/README.md']),
    step('b', ['/ws/out/chart.PNG', '/ws/report.html']),
    user,
    step('c', ['report.html']),
  ];
  expect([...madeFiles(entries, '/ws')]).toEqual([
    [2, [{ path: 'report.html', name: 'report.html', picture: false }, { path: 'out/chart.PNG', name: 'chart.PNG', picture: true }]],
    [4, [{ path: 'report.html', name: 'report.html', picture: false }]],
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
