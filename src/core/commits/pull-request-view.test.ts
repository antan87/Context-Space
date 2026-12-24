import { describe, expect, it } from 'vitest';
import { chooseMergeMethod, mergeRefusal, parseUnifiedDiff, plainCommentBody, toPullRequestView, unquoteGitPath, type GqlPullRequest } from './pull-request-view.js';

const DIFF = [
  'diff --git a/src/a.ts b/src/a.ts',
  'index 111..222 100644',
  '--- a/src/a.ts',
  '+++ b/src/a.ts',
  '@@ -10,4 +10,5 @@ function main() {',
  ' const a = 1;',
  '-const b = 2;',
  '+const b = 3;',
  '+const c = 4;',
  ' return a;',
  '\\ No newline at end of file',
  'diff --git a/old/name.ts b/new/name.ts',
  'similarity index 90%',
  'rename from old/name.ts',
  'rename to new/name.ts',
  '--- a/old/name.ts',
  '+++ b/new/name.ts',
  '@@ -1 +1 @@',
  '-x',
  '+y',
  'diff --git a/logo.png b/logo.png',
  'new file mode 100644',
  'Binary files /dev/null and b/logo.png differ',
  'diff --git a/gone.ts b/gone.ts',
  'deleted file mode 100644',
  '--- a/gone.ts',
  '+++ /dev/null',
  '@@ -1,2 +0,0 @@',
  '-one',
  '-two',
  '',
].join('\n');

describe('parseUnifiedDiff', () => {
  it('numbers each line in the old and the new file', () => {
    const [file] = parseUnifiedDiff(DIFF);
    expect(file!.path).toBe('src/a.ts');
    expect(file!.hunks).toHaveLength(1);
    expect(file!.hunks[0]!.header).toBe('function main() {');
    expect(file!.hunks[0]!.lines).toEqual([
      { kind: ' ', text: 'const a = 1;', old: 10, new: 10 },
      { kind: '-', text: 'const b = 2;', old: 11 },
      { kind: '+', text: 'const b = 3;', new: 11 },
      { kind: '+', text: 'const c = 4;', new: 12 },
      { kind: ' ', text: 'return a;', old: 12, new: 13 },
    ]);
  });

  it('knows renamed, binary and deleted files', () => {
    const [, renamed, binary, deleted] = parseUnifiedDiff(DIFF);
    expect(renamed).toMatchObject({ path: 'new/name.ts', from: 'old/name.ts' });
    expect(binary).toMatchObject({ path: 'logo.png', binary: true, hunks: [] });
    expect(deleted!.path).toBe('gone.ts');
    expect(deleted!.hunks[0]!.lines.map((l) => [l.kind, l.old])).toEqual([['-', 1], ['-', 2]]);
  });

  it('keeps the first lines of a long diff and counts the rest', () => {
    const files = parseUnifiedDiff(DIFF, { file: 3, total: 4 });
    expect(files[0]!.hunks[0]!.lines).toHaveLength(3);
    expect(files[0]!.more).toBe(2);
    expect(files[1]!.hunks[0]!.lines).toHaveLength(1);
    expect(files[1]!.more).toBe(1);
    expect(files[3]!.hunks).toEqual([]);
    expect(files[3]!.more).toBe(2);
  });
});

describe('unquoteGitPath', () => {
  it('reads Git’s quoted paths back as their own text', () => {
    expect(unquoteGitPath('"b/caf\\303\\251.ts"')).toBe('b/café.ts');
    expect(unquoteGitPath('"a/tab\\there \\"q\\".ts"')).toBe('a/tab\there "q".ts');
    expect(unquoteGitPath('src/plain.ts')).toBe('src/plain.ts');
  });

  it('keeps a quoted file’s diff under its real name', () => {
    const [file] = parseUnifiedDiff([
      'diff --git "a/caf\\303\\251.ts" "b/caf\\303\\251.ts"',
      '--- "a/caf\\303\\251.ts"',
      '+++ "b/caf\\303\\251.ts"',
      '@@ -1 +1 @@',
      '-a',
      '+b',
    ].join('\n'));
    expect(file).toMatchObject({ path: 'café.ts' });
    expect(file!.from).toBeUndefined();
    expect(file!.hunks[0]!.lines).toHaveLength(2);
  });
});

describe('plainCommentBody', () => {
  it('keeps the reviewer’s code exactly, HTML and all', () => {
    const body = 'Use this:\n\n```tsx\n<div className="x"><!-- note --><br/>Hello</div>\n```\n\nNot `<span>` but <b>bold</b>.';
    expect(plainCommentBody(body)).toBe('Use this:\n\n```tsx\n<div className="x"><!-- note --><br/>Hello</div>\n```\n\nNot `<span>` but bold.');
  });

  it('keeps a person’s own folded sections, in any script, and drops only the bot’s machine ones', () => {
    expect(plainCommentBody('<details><summary>Tools to reproduce</summary>Run it twice.</details>')).toBe('**Tools to reproduce**\n\nRun it twice.');
    expect(plainCommentBody('<details><summary>Пояснение</summary>Текст.</details>')).toBe('**Пояснение**\n\nТекст.');
    expect(plainCommentBody('Kept<details><summary>📒 Files selected for processing (2)</summary>a.ts</details>')).toBe('Kept');
    expect(plainCommentBody('Kept<details><summary>🧰 Tools used</summary>x</details>')).toBe('Kept');
  });

  it('keeps what a person reads and drops what was written for a machine', () => {
    const body = [
      '<!-- coderabbit-ai-generated:v1 -->',
      '_⚠️ Potential issue_ | **<picture><img src="x.svg" /></picture> Minor**',
      '',
      '**Exclude generated answer timestamps.**',
      '',
      'Two reads compare unequal.<br>Normalize it.',
      '',
      '<details>',
      '<summary>🤖 Prompt for AI Agents</summary>',
      '',
      'Verify each finding against the current code.',
      '</details>',
      '<details><summary>Why it matters</summary><dl><dd>The news stays.</dd></dl></details>',
    ].join('\n');
    expect(plainCommentBody(body)).toBe([
      '_⚠️ Potential issue_ | **Minor**',
      '',
      '**Exclude generated answer timestamps.**',
      '',
      'Two reads compare unequal.',
      'Normalize it.',
      '',
      '**Why it matters**',
      '',
      'The news stays.',
    ].join('\n'));
  });

  it('leaves no comment or tag that taking one out would put together', () => {
    expect(plainCommentBody('<!<!-- a -->-- b -->Kept')).toBe('Kept');
    expect(plainCommentBody('Kept<!-- never closed')).toBe('Kept');
    expect(plainCommentBody('<details><summary><scr<b>ipt>Why</summary>Body</details>')).toBe('**iptWhy**\n\nBody');
  });

  it('opens nested folds from the inside out', () => {
    expect(plainCommentBody('<details><summary>Outer</summary><details><summary>Review info</summary>secret</details>kept</details>'))
      .toBe('**Outer**\n\nkept');
  });
});

describe('toPullRequestView', () => {
  const pr: GqlPullRequest = {
    number: 562, title: 'Read an answer as a page', url: 'https://github.com/o/r/pull/562', state: 'OPEN', isDraft: false,
    mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN', reviewDecision: null,
    headRefName: 'feat/answer-document', baseRefName: 'main', headRefOid: 'abc', additions: 606, deletions: 335,
    commits: { totalCount: 6 },
    files: { totalCount: 101, nodes: [{ path: 'src/a.ts', additions: 2, deletions: 1, changeType: 'MODIFIED' }, { path: 'b.png', additions: 0, deletions: 0, changeType: 'ADDED' }] },
    reviewThreads: { totalCount: 2, nodes: [{ isResolved: false, isOutdated: false, path: 'src/a.ts', line: 11, diffSide: 'LEFT', comments: { nodes: [{ author: { login: 'coderabbitai' }, body: 'On the removed line.' }] } }, { isResolved: true, isOutdated: false, path: 'src/a.ts', line: 11, comments: { nodes: [
      { author: { login: 'coderabbitai' }, body: '<!-- x -->Fix it.', createdAt: '2026-12-19T06:30:00Z', url: 'u1' },
      { author: { login: 'antan87' }, body: 'Fixed in a729701f.', createdAt: '2026-12-19T07:00:00Z', url: 'u2' },
    ] } }] },
    reviews: { nodes: [{ author: { login: 'coderabbitai' }, state: 'COMMENTED', body: '<!-- only a marker -->', submittedAt: 't', url: 'r1' },
      { author: { login: 'coderabbitai' }, state: 'COMMENTED', body: 'Two findings.', submittedAt: 't2', url: 'r2' }] },
    last: { nodes: [{ commit: { statusCheckRollup: { contexts: { totalCount: 4, nodes: [
      { __typename: 'CheckRun', name: 'build (ubuntu)', status: 'COMPLETED', conclusion: 'SUCCESS', detailsUrl: 'd1', checkSuite: { workflowRun: { workflow: { name: 'CI' } } } },
      { __typename: 'CheckRun', name: 'build (macos)', status: 'COMPLETED', conclusion: 'CANCELLED', checkSuite: { workflowRun: { workflow: { name: 'CI' } } } },
      { __typename: 'CheckRun', name: 'e2e 1', status: 'IN_PROGRESS', conclusion: null, checkSuite: null },
      { __typename: 'StatusContext', context: 'CodeRabbit', state: 'SUCCESS', targetUrl: null },
    ] } } } }] },
  };

  it('joins files with their diff, threads with their replies, and checks with their workflow', () => {
    const view = toPullRequestView('NexusFlow', 'o/r', pr, parseUnifiedDiff(DIFF), new Date('2026-12-20T00:00:00Z'));
    expect(view).toMatchObject({ repo: 'NexusFlow', hostRepo: 'o/r', number: 562, state: 'OPEN', commits: 6, filesMore: 99, at: '2026-12-20T00:00:00.000Z' });
    expect(view.files[0]!.diff?.hunks[0]!.lines).toHaveLength(5);
    expect(view.files[1]).toEqual({ path: 'b.png', additions: 0, deletions: 0, change: 'added' });
    expect(view.threads.shift()).toMatchObject({ line: 11, side: 'LEFT', resolved: false });
    expect(view.threads[0]).toMatchObject({ path: 'src/a.ts', line: 11, side: 'RIGHT', resolved: true });
    expect(view.threads[0]!.comments.map((c) => [c.author, c.body])).toEqual([['coderabbitai', 'Fix it.'], ['antan87', 'Fixed in a729701f.']]);
    expect(view.reviews.map((r) => r.body)).toEqual(['Two findings.']);
    expect(view.checks).toEqual([
      { group: 'CI', name: 'build (ubuntu)', state: 'success', url: 'd1' },
      { group: 'CI', name: 'build (macos)', state: 'cancelled' },
      { group: 'Other', name: 'e2e 1', state: 'pending' },
      { group: 'Other', name: 'CodeRabbit', state: 'success' },
    ]);
  });
});

describe('whose comment it is', () => {
  it('marks what this account wrote, in conversations, general comments and reviews', () => {
    let count = 0;
    const said = (viewerDidAuthor: boolean) => ({ author: { login: 'a' }, body: 'Text', url: `u#${(count += 1)}`, viewerDidAuthor });
    const first = said(false);
    const view = toPullRequestView('r', 'o/r', {
      number: 1, title: 't', url: 'u', state: 'OPEN', isDraft: false, headRefName: 'h', baseRefName: 'main', headRefOid: 'a', additions: 0, deletions: 0,
      reviewThreads: { nodes: [
        { path: 'a.ts', comments: { nodes: [said(false), said(true)] } },
        // Longer than one read: its newest comments come apart, and may overlap the first ones.
        { path: 'long.ts', comments: { nodes: [first] }, latest: { nodes: [first, said(true), said(false)] } },
      ] },
      // More conversations than one read has: the newest come apart too.
      newestThreads: { nodes: [{ path: 'newest.ts', comments: { nodes: [{ ...said(false), pullRequestReview: { url: 'u#review' } }] } }] },
      comments: { nodes: [said(true), said(false)] },
      reviews: { nodes: [said(true), said(false)] },
    }, [], new Date());
    expect(view.threads.map((t) => t.comments.map((c) => c.mine))).toEqual([[undefined, true], [undefined, true, undefined], [undefined]]);
    expect(view.threads[2]!.comments[0]!.review).toBe('u#review');
    expect(view.issueComments!.map((c) => c.mine)).toEqual([true, undefined]);
    expect(view.reviews.map((r) => r.mine)).toEqual([true, undefined]);
  });
});

describe('chooseMergeMethod', () => {
  it('takes the repository default when it is allowed, else the first allowed way', () => {
    expect(chooseMergeMethod({ viewerDefaultMergeMethod: 'SQUASH', mergeCommitAllowed: true, squashMergeAllowed: true })).toBe('squash');
    expect(chooseMergeMethod({ viewerDefaultMergeMethod: 'REBASE', mergeCommitAllowed: true, rebaseMergeAllowed: false })).toBe('merge');
    expect(chooseMergeMethod({ mergeCommitAllowed: false, squashMergeAllowed: true })).toBe('squash');
    expect(chooseMergeMethod(null)).toBe('merge');
  });
});

describe('mergeRefusal', () => {
  const sha = 'a'.repeat(40);
  const shown = { hostRepo: 'antan87/Context-Space', base: 'main', headSha: sha };
  const facts = (pr: Partial<NonNullable<Parameters<typeof mergeRefusal>[4]['pullRequest']>> = {}, queue = false) => ({
    mergeQueue: queue ? { id: 'q' } : null,
    pullRequest: { state: 'OPEN', headRefName: 'feat/pr-view', headRefOid: sha, baseRefName: 'main', isCrossRepository: false, headRepository: { nameWithOwner: 'antan87/Context-Space' }, ...pr },
  });
  const refuse = (f: ReturnType<typeof facts>, branch: string | null = 'feat/pr-view', host = 'antan87/Context-Space') => mergeRefusal(569, branch ? ['feat/next', branch] : [], host, shown, f);

  it('lets the pull request that was shown and confirmed through', () => {
    expect(refuse(facts())).toBeNull();
    expect(mergeRefusal(569, ['feat/pr-view'], 'ANTAN87/context-space', shown, facts())).toBeNull();
  });

  it('stops it when anything the person confirmed has changed', () => {
    expect(refuse(facts({ headRefOid: 'b'.repeat(40) }))).toBe('#569 has new commits since you looked. Read it again before merging.');
    expect(refuse(facts({ baseRefName: 'release' }))).toBe('#569 now goes into release, not main. Read it again before merging.');
    expect(refuse(facts(), 'feat/pr-view', 'someone/fork')).toBe('This repository’s remote is now someone/fork, not antan87/Context-Space. Read it again before merging.');
    expect(refuse(facts({ state: 'MERGED' }))).toBe('#569 is merged already.');
  });

  it('merges only a pull request of one of this work’s own branches, from this repository', () => {
    const notOurs = '#569 is not a pull request of this work’s branch, so it is not merged from here.';
    expect(refuse(facts({ headRefName: 'other' }))).toBe(notOurs);
    expect(refuse(facts({ isCrossRepository: true, headRepository: { nameWithOwner: 'someone/Context-Space' } }))).toBe(notOurs);
    expect(refuse(facts(), null)).toBe(notOurs);
  });

  it('leaves a base with a merge queue to GitHub', () => {
    expect(refuse(facts({}, true))).toBe('main uses a merge queue, so #569 is merged on GitHub.');
  });

  it('says when there is no such pull request', () => {
    expect(refuse({ mergeQueue: null, pullRequest: null })).toBe('antan87/Context-Space has no pull request #569.');
  });
});
