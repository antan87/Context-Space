import { describe, expect, it } from 'vitest';
import { askAboutText, countChecks, mergeTargetOf, sameMergeTarget, waitsFor, type PullRequestThread, type PullRequestView } from './pullRequests.js';

const thread = (body: string, line: number | null = 172): PullRequestThread => ({
  path: 'gui/src/features/board/AnswerDocument.tsx', line, side: 'RIGHT', resolved: false, outdated: false,
  comments: [{ author: 'coderabbitai', body, at: '2026-12-19T09:51:00Z', url: 'https://github.com/o/r/pull/562#discussion_r1' }],
});

describe('askAboutText', () => {
  it('says where the comment is, whose it is and its link, and quotes its start', () => {
    expect(askAboutText({ number: 562 }, thread('**Preserve line locations.**\n\nA link to a line opens the file, but not at the line.'))).toBe(
      'About coderabbitai’s comment on #562, gui/src/features/board/AnswerDocument.tsx line 172 (https://github.com/o/r/pull/562#discussion_r1):\n'
      + '> **Preserve line locations.**\n> A link to a line opens the file, but not at the line.\n\n',
    );
  });

  it('quotes only the start of a long comment', () => {
    const text = askAboutText({ number: 562 }, thread(`First line.\n${'x'.repeat(400)}`, null));
    expect(text).toContain('AnswerDocument.tsx (https://');
    expect(text).toContain('> First line.\n> …\n\n');
    const one = askAboutText({ number: 562 }, thread('y'.repeat(400)));
    expect(one).toContain(`> ${'y'.repeat(280)}…\n\n`);
  });
});

describe('waitsFor', () => {
  const pr = { state: 'OPEN', draft: false, mergeable: 'MERGEABLE', mergeState: 'CLEAN', reviewDecision: null, base: 'main', checks: [], checksMore: 0 } as unknown as PullRequestView;
  it('names the first thing that holds the pull request', () => {
    expect(waitsFor(pr, countChecks([{ group: 'CI', name: 'a', state: 'success' }]))).toBe('Ready to merge.');
    expect(waitsFor(pr, countChecks([{ group: 'CI', name: 'a', state: 'pending' }]))).toBe('Checks are running.');
    expect(waitsFor({ ...pr, mergeable: 'CONFLICTING' }, countChecks([]))).toBe('It has conflicts with main.');
    expect(waitsFor({ ...pr, state: 'MERGED' }, countChecks([]))).toBe('');
    expect(waitsFor({ ...pr, checksMore: 3, checks: [{ group: 'CI', name: 'a', state: 'success' }] }, countChecks([{ group: 'CI', name: 'a', state: 'success' }])))
      .toBe('GitHub sent 1 of 4 checks; the rest are on GitHub.');
  });
});

describe('sameMergeTarget', () => {
  const target = { repo: 'NexusFlow', hostRepo: 'antan87/Context-Space', number: 569, headSha: 'a'.repeat(40), base: 'main', mergeMethod: 'merge' as const };
  it('matches only when everything confirmed is the same', () => {
    expect(sameMergeTarget(null, target)).toBe(false);
    expect(sameMergeTarget(mergeTargetOf({ ...target, title: 'x' } as typeof target), target)).toBe(true);
    for (const change of [{ headSha: 'b'.repeat(40) }, { base: 'release' }, { number: 570 }, { hostRepo: 'someone/fork' }, { repo: 'other' }, { mergeMethod: 'squash' as const }]) {
      expect(sameMergeTarget(target, { ...target, ...change })).toBe(false);
    }
  });
});
