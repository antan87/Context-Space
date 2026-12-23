import { describe, expect, it } from 'vitest';
import {
  firstCommentLine,
  matchWorkspacePullRequestLink,
  parsePullRequestUrl,
  pullRequestSuggestions,
  resolvePullRequestTarget,
} from './pullRequestLinks.js';
import type { PullRequestListItem, PullRequestView } from './pullRequests.js';

const workspacePrs: PullRequestListItem[] = [
  { repo: 'NexusFlow', number: 562, title: 'Read an answer as a page', state: 'OPEN', url: 'https://github.com/antan87/Context-Space/pull/562' },
];

describe('parsePullRequestUrl', () => {
  it('parses a PR link, review comment, issue comment and review', () => {
    expect(parsePullRequestUrl('https://github.com/antan87/Context-Space/pull/562')).toEqual({
      kind: 'pr',
      hostRepo: 'antan87/Context-Space',
      number: 562,
      url: 'https://github.com/antan87/Context-Space/pull/562',
    });
    expect(parsePullRequestUrl('https://github.com/antan87/Context-Space/pull/562#discussion_r12345')).toEqual({
      kind: 'review-comment',
      hostRepo: 'antan87/Context-Space',
      number: 562,
      commentId: 'discussion_r12345',
      numericId: '12345',
      url: 'https://github.com/antan87/Context-Space/pull/562#discussion_r12345',
    });
    expect(parsePullRequestUrl('https://github.com/antan87/Context-Space/pull/562#issuecomment-67890')).toEqual({
      kind: 'issue-comment',
      hostRepo: 'antan87/Context-Space',
      number: 562,
      commentId: 'issuecomment-67890',
      numericId: '67890',
      url: 'https://github.com/antan87/Context-Space/pull/562#issuecomment-67890',
    });
  });

  it('strips trailing punctuation from URLs', () => {
    expect(parsePullRequestUrl('https://github.com/antan87/Context-Space/pull/562.')).toMatchObject({ kind: 'pr', number: 562 });
    expect(parsePullRequestUrl('https://github.com/antan87/Context-Space/pull/562#discussion_r12345),')).toMatchObject({
      kind: 'review-comment',
      commentId: 'discussion_r12345',
    });
    expect(parsePullRequestUrl('https://github.com/antan87/Context-Space/pull/562#issuecomment-67890;')).toMatchObject({
      kind: 'issue-comment',
      commentId: 'issuecomment-67890',
    });
  });

  it('rejects other hosts, non-PR paths and unknown fragments', () => {
    expect(parsePullRequestUrl('https://gitlab.com/antan87/Context-Space/pull/562')).toBeNull();
    expect(parsePullRequestUrl('https://dev.azure.com/org/proj/_git/repo/commit/abcdef')).toBeNull();
    expect(parsePullRequestUrl('https://dev.azure.com/org/proj/_git/repo/pullrequest/562/files')).toBeNull();
    expect(parsePullRequestUrl('https://dev.azure.com/org/proj/_git/repo/pullrequest/562#top')).toBeNull();
    expect(parsePullRequestUrl('https://dev.azure.com/org/proj/_git/repo/pullrequest/562?discussionId=abc')).toBeNull();
    expect(parsePullRequestUrl('https://visualstudio.com/proj/_git/repo/pullrequest/562')).toBeNull();
    expect(parsePullRequestUrl('https://my-org.visualstudio.com/DefaultCollection/_git/repo/pullrequest/562')).toBeNull();
    expect(parsePullRequestUrl('https://dev.azure.com/org/a%2Fb/_git/repo/pullrequest/562')).toBeNull();
    expect(parsePullRequestUrl('https://github.com/antan87/Context-Space/issues/562')).toBeNull();
    expect(parsePullRequestUrl('https://github.com/antan87/Context-Space/pull/562/commits/abc')).toBeNull();
    expect(parsePullRequestUrl('https://github.com/antan87/Context-Space/pull/562#top')).toBeNull();
    expect(parsePullRequestUrl('not a url')).toBeNull();
  });

  it('parses Azure DevOps PR and comment URLs (dev.azure.com, visualstudio.com, DefaultCollection, encoded names)', () => {
    expect(parsePullRequestUrl('https://dev.azure.com/my-org/My%20Project/_git/My%20Repo/pullrequest/42')).toEqual({
      kind: 'pr',
      hostRepo: 'my-org/My Project/My Repo',
      number: 42,
      url: 'https://dev.azure.com/my-org/My%20Project/_git/My%20Repo/pullrequest/42',
    });
    expect(parsePullRequestUrl('https://my-org.visualstudio.com/My%20Project/_git/My%20Repo/pullrequest/42')).toEqual({
      kind: 'pr',
      hostRepo: 'my-org/My Project/My Repo',
      number: 42,
      url: 'https://dev.azure.com/my-org/My%20Project/_git/My%20Repo/pullrequest/42',
    });
    expect(parsePullRequestUrl('https://my-org.visualstudio.com/DefaultCollection/My%20Project/_git/My%20Repo/pullrequest/42.')).toEqual({
      kind: 'pr',
      hostRepo: 'my-org/My Project/My Repo',
      number: 42,
      url: 'https://dev.azure.com/my-org/My%20Project/_git/My%20Repo/pullrequest/42',
    });
    expect(parsePullRequestUrl('https://dev.azure.com/my-org/My%20Project/_git/My%20Repo/pullrequest/42?discussionId=12')).toEqual({
      kind: 'review-comment',
      hostRepo: 'my-org/My Project/My Repo',
      number: 42,
      commentId: 'discussionId=12',
      numericId: '12',
      url: 'https://dev.azure.com/my-org/My%20Project/_git/My%20Repo/pullrequest/42?discussionId=12',
    });
    expect(parsePullRequestUrl('https://dev.azure.com/my-org/My%20Project/_git/My%20Repo/pullrequest/42?discussionId=12#comment-7')).toEqual({
      kind: 'review-comment',
      hostRepo: 'my-org/My Project/My Repo',
      number: 42,
      commentId: 'discussionId=12#comment-7',
      numericId: '7',
      url: 'https://dev.azure.com/my-org/My%20Project/_git/My%20Repo/pullrequest/42?discussionId=12#comment-7',
    });
  });
});

describe('matchWorkspacePullRequestLink', () => {
  it('matches Azure DevOps links across host forms and case-insensitive hostRepo', () => {
    const azurePrs: PullRequestListItem[] = [
      { host: 'azure', repo: 'Service', number: 42, title: 'Update service', state: 'OPEN', url: 'https://dev.azure.com/My-Org/My%20Project/_git/My%20Repo/pullrequest/42' },
    ];
    expect(matchWorkspacePullRequestLink('https://MY-ORG.visualstudio.com/DefaultCollection/my%20project/_git/MY%20REPO/pullrequest/42', azurePrs)).toMatchObject({
      kind: 'pr',
      repo: 'Service',
      hostRepo: 'my-org/my project/MY REPO',
      number: 42,
    });
    expect(matchWorkspacePullRequestLink('https://dev.azure.com/MY-ORG/my%20project/_git/MY%20REPO/pullrequest/42', azurePrs)).toMatchObject({
      kind: 'pr',
      repo: 'Service',
      hostRepo: 'MY-ORG/my project/MY REPO',
      number: 42,
    });
    expect(matchWorkspacePullRequestLink('https://dev.azure.com/my-org/My%20Project/_git/My%20Repo/pullrequest/42?_a=files&discussionId=12', azurePrs)).toMatchObject({
      kind: 'review-comment',
      repo: 'Service',
      commentId: 'discussionId=12',
    });
    expect(matchWorkspacePullRequestLink('https://dev.azure.com/other/My%20Project/_git/My%20Repo/pullrequest/42', azurePrs)).toBeNull();
  });

  it('matches links belonging to this workspace (case-insensitive owner/repo) and ignores other repos or PR numbers', () => {
    expect(matchWorkspacePullRequestLink('https://github.com/ANTAN87/context-space/pull/562', workspacePrs)).toMatchObject({
      kind: 'pr',
      repo: 'NexusFlow',
      number: 562,
    });
    expect(matchWorkspacePullRequestLink('https://github.com/antan87/Context-Space/pull/562#discussion_r99', workspacePrs)).toMatchObject({
      kind: 'review-comment',
      repo: 'NexusFlow',
      commentId: 'discussion_r99',
    });
    expect(matchWorkspacePullRequestLink('https://github.com/other/repo/pull/562', workspacePrs)).toBeNull();
    expect(matchWorkspacePullRequestLink('https://github.com/antan87/Context-Space/pull/999', workspacePrs)).toBeNull();
    expect(matchWorkspacePullRequestLink('https://gitlab.com/antan87/Context-Space/pull/562', workspacePrs)).toBeNull();
  });
});

describe('pullRequestSuggestions', () => {
  const basePr = {
    repo: 'NexusFlow', hostRepo: 'o/r', number: 562, title: 'T', url: 'https://github.com/o/r/pull/562',
    state: 'OPEN', draft: false, head: 'feat/x', base: 'main', headSha: 'a'.repeat(40),
    commits: 1, additions: 1, deletions: 0, mergedAt: null, mergeable: 'MERGEABLE', mergeState: 'CLEAN',
    reviewDecision: null, mergeMethod: 'merge', files: [], filesMore: 0, threads: [], threadsMore: 0,
    reviews: [], issueComments: [], checks: [], checksMore: 0, at: '2026-12-20T00:00:00Z',
  } as PullRequestView;

  it('hides the reviewer chip when there are no comments, names the top bot when bots commented, or says the reviewers when humans did', () => {
    expect(pullRequestSuggestions(basePr).map((c) => c.text)).toEqual([
      'What changed?',
      "What's left before merge?",
    ]);

    const withBot: PullRequestView = {
      ...basePr,
      threads: [
        { path: 'a.ts', line: 1, side: 'RIGHT', resolved: false, outdated: false, comments: [{ author: 'coderabbitai', body: 'One', at: '', url: 'u1' }] },
        { path: 'b.ts', line: 2, side: 'RIGHT', resolved: false, outdated: false, comments: [{ author: 'coderabbitai', body: 'Two', at: '', url: 'u2' }] },
        { path: 'c.ts', line: 3, side: 'RIGHT', resolved: false, outdated: false, comments: [{ author: 'copilot', body: 'Three', at: '', url: 'u3' }] },
      ],
    };
    expect(pullRequestSuggestions(withBot).map((c) => c.text)).toEqual([
      'What did CodeRabbit say?',
      'What changed?',
      "What's left before merge?",
    ]);

    const withHuman: PullRequestView = {
      ...basePr,
      threads: [
        { path: 'a.ts', line: 1, side: 'RIGHT', resolved: false, outdated: false, comments: [{ author: 'alice', body: 'Looks good', at: '', url: 'u1' }] },
      ],
    };
    expect(pullRequestSuggestions(withHuman).map((c) => c.text)).toEqual([
      'What did the reviewers say?',
      'What changed?',
      "What's left before merge?",
    ]);
  });
});

describe('resolvePullRequestTarget and firstCommentLine', () => {
  const pr = {
    repo: 'NexusFlow', hostRepo: 'o/r', number: 562, title: 'T', url: 'https://github.com/o/r/pull/562',
    state: 'OPEN', draft: false, head: 'feat/x', base: 'main', headSha: 'a'.repeat(40),
    commits: 1, additions: 1, deletions: 0, mergedAt: null, mergeable: 'MERGEABLE', mergeState: 'CLEAN',
    reviewDecision: null, mergeMethod: 'merge', files: [], filesMore: 0,
    threads: [
      { path: 'src/a.ts', line: 11, side: 'RIGHT', resolved: false, outdated: false, comments: [{ author: 'coderabbitai', body: '**Fix it.**\n\nDetails.', at: '', url: 'https://github.com/o/r/pull/562#discussion_r202' }] },
    ],
    threadsMore: 0,
    reviews: [],
    issueComments: [{ author: 'coderabbitai', body: 'Summary', at: '', url: 'https://github.com/o/r/pull/562#issuecomment-303' }],
    checks: [], checksMore: 0, at: '2026-12-20T00:00:00Z',
  } as PullRequestView;

  it('opens a line comment on Code by default and on Comments when requested', () => {
    expect(resolvePullRequestTarget(pr, { comment: 'discussion_r202' })).toEqual({
      tab: 'code',
      file: 'src/a.ts',
      spot: { line: 11, side: 'RIGHT' },
      commentUrl: 'https://github.com/o/r/pull/562#discussion_r202',
    });
    expect(resolvePullRequestTarget(pr, { tab: 'comments', comment: '202' })).toEqual({
      tab: 'comments',
      file: null,
      spot: null,
      commentUrl: 'https://github.com/o/r/pull/562#discussion_r202',
    });
    expect(resolvePullRequestTarget(pr, { comment: 'issuecomment-303' })).toEqual({
      tab: 'comments',
      file: null,
      spot: null,
      commentUrl: 'https://github.com/o/r/pull/562#issuecomment-303',
    });
  });

  it('resolves Azure DevOps discussionId and discussionId#comment-id links', () => {
    const azureUrl = 'https://dev.azure.com/org/project/_git/repo/pullrequest/42';
    const azurePr = {
      ...pr,
      host: 'azure' as const,
      hostRepo: 'org/project/repo',
      number: 42,
      url: azureUrl,
      threads: [
        {
          path: 'src/service.ts',
          line: 14,
          side: 'RIGHT' as const,
          resolved: false,
          outdated: false,
          comments: [
            { author: 'alice', body: 'Check null', at: '', url: `${azureUrl}?discussionId=12#comment-1` },
            { author: 'bob', body: 'Fixed it', at: '', url: `${azureUrl}?discussionId=12#comment-2` },
          ],
        },
        {
          path: '',
          line: null,
          side: 'RIGHT' as const,
          resolved: false,
          outdated: false,
          comments: [
            { author: 'carol', body: 'Looks good overall', at: '', url: `${azureUrl}?discussionId=20#comment-1` },
          ],
        },
      ],
      issueComments: [],
    };
    expect(resolvePullRequestTarget(azurePr, { comment: 'discussionId=12' })).toEqual({
      tab: 'code',
      file: 'src/service.ts',
      spot: { line: 14, side: 'RIGHT' },
      commentUrl: `${azureUrl}?discussionId=12#comment-1`,
    });
    expect(resolvePullRequestTarget(azurePr, { comment: 'discussionId=12#comment-2' })).toEqual({
      tab: 'code',
      file: 'src/service.ts',
      spot: { line: 14, side: 'RIGHT' },
      commentUrl: `${azureUrl}?discussionId=12#comment-2`,
    });
    expect(resolvePullRequestTarget(azurePr, { comment: 'discussionId=20' })).toEqual({
      tab: 'comments',
      file: null,
      spot: null,
      commentUrl: `${azureUrl}?discussionId=20#comment-1`,
    });
    // Non-PR or foreign-host URLs carrying discussionId must not match a PR comment.
    expect(resolvePullRequestTarget(azurePr, { comment: 'https://evil.example.com/page?discussionId=12' }).commentUrl).toBeNull();
    expect(resolvePullRequestTarget(azurePr, { comment: 'https://dev.azure.com/org/project/_git/repo/commit/abc?discussionId=12' }).commentUrl).toBeNull();
    expect(resolvePullRequestTarget(azurePr, { comment: 'https://dev.azure.com/other/project/_git/repo/pullrequest/42?discussionId=12' }).commentUrl).toBeNull();
  });

  it('cleans markdown bold/heading markers from the first line', () => {
    expect(firstCommentLine('**Preserve line locations.**\n\nMore text.')).toBe('Preserve line locations.');
    // CodeRabbit opens with a GitHub alert marker: the card shows the words after it.
    expect(firstCommentLine('> [!IMPORTANT]\n> Review skipped\n>\n> Auto reviews are disabled.')).toBe('Review skipped');
    expect(firstCommentLine('[!NOTE] Two findings, both small.')).toBe('Two findings, both small.');
    expect(firstCommentLine('### Summary\n\nBody')).toBe('Summary');
  });

  it('opens a path named from the workspace folder, but keeps a real folder named like the repository', () => {
    const pr = { repo: 'NexusFlow', files: [{ path: 'src/a.ts' }, { path: 'NexusFlow/Program.cs' }], threads: [], reviews: [] } as unknown as Parameters<typeof resolvePullRequestTarget>[0];
    expect(resolvePullRequestTarget(pr, { path: 'NexusFlow/src/a.ts' }).file).toBe('src/a.ts');
    expect(resolvePullRequestTarget(pr, { path: 'NexusFlow/Program.cs' }).file).toBe('NexusFlow/Program.cs');
    expect(resolvePullRequestTarget(pr, { path: 'src/a.ts' }).file).toBe('src/a.ts');
    // A file past GitHub's file list is known from its comment threads.
    const longPr = { ...pr, files: [], threads: [{ path: 'src/x.ts', line: 1, side: 'RIGHT', resolved: false, outdated: false, comments: [] }] } as unknown as typeof pr;
    expect(resolvePullRequestTarget(longPr, { path: 'NexusFlow/src/x.ts' }).file).toBe('src/x.ts');
  });
});
