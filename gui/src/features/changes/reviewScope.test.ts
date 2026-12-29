import { describe, expect, it } from 'vitest';
import type { WorkspaceRepository } from '../../types.js';
import { withTab, buildRepoScope, branchText, isUnchangedFile, plainBranch, repoCountText, repoDescription, repoLineParts, repoLineText, tabLabels } from './reviewScope.js';
import { summarizeChanges } from '../../lib/content/changeSummary.js';

const live = (patch: Partial<WorkspaceRepository> & { name: string }): WorkspaceRepository => ({
  access: 'isolated', editable: true, path: `/w/${patch.name}`, sourcePath: `/p/${patch.name}`, branch: 'keep-draft', expectedBranch: 'keep-draft',
  onExpectedBranch: true, baseBranch: 'main', headSha: null, dirty: false, changedFiles: [], ahead: null, behind: null, remoteUrl: null, ...patch,
});

describe('the repository scope of the Review panel', () => {
  it('writes branch names as plain text', () => {
    expect(plainBranch('refs/heads/keep-draft')).toBe('keep-draft');
    expect(plainBranch('refs/remotes/origin/main')).toBe('origin/main');
    expect(plainBranch(null)).toBeNull();
    const [repo] = buildRepoScope([{ repoName: 'desktop-app' }], [live({ name: 'desktop-app', branch: 'refs/heads/keep-draft', baseBranch: 'refs/heads/main' })]);
    expect(repoDescription(repo!)).toBe('desktop-app · keep-draft → main · worktree');
  });

  it('describes exactly the listed repositories, whatever else the live state knows', () => {
    const scope = buildRepoScope([{ repoName: 'b' }, { repoName: 'a' }], [live({ name: 'a' }), live({ name: 'b', access: 'reference' }), live({ name: 'c' })]);
    expect(scope.map((repo) => repo.name)).toEqual(['b', 'a']);
    expect(scope[0]!.place).toBe('read-only');
    expect(repoCountText(scope.length)).toBe('2 repos');
    expect(repoCountText(1)).toBe('1 repo');
  });

  it('builds the line above the open file', () => {
    const [repo] = buildRepoScope([{ repoName: 'desktop-app' }], [live({ name: 'desktop-app' })]);
    expect(repoLineText('src/drafts/draftStore.ts', repo, 'desktop-app')).toBe('draftStore.ts · desktop-app · keep-draft → main · worktree');
  });

  it('splits the line so only the branch name can give way, and the parts read as the line does', () => {
    const [repo] = buildRepoScope([{ repoName: 'desktop-app' }], [live({ name: 'desktop-app' })]);
    const parts = repoLineParts('src/drafts/draftStore.ts', repo, 'desktop-app');
    expect(parts).toEqual({ head: 'draftStore.ts · desktop-app · ', branch: 'keep-draft', tail: ' → main · worktree' });
    expect(parts.head + parts.branch + parts.tail).toBe(repoLineText('src/drafts/draftStore.ts', repo, 'desktop-app'));
    const same = buildRepoScope([{ repoName: 'web' }], [live({ name: 'web', branch: 'main', access: 'reference' })]);
    const plain = repoLineParts('a/index.ts', same[0], 'web');
    expect(plain.head + plain.branch + plain.tail).toBe('index.ts · web · main · read-only');
    expect(repoLineParts('a/b.ts', undefined, 'other')).toEqual({ head: 'b.ts · other', branch: '', tail: '' });
  });

  it('still names the repository while the live state has not arrived', () => {
    const [repo] = buildRepoScope([{ repoName: 'desktop-app' }], undefined);
    expect(repoLineText('a/b.ts', repo, 'desktop-app')).toBe('b.ts · desktop-app');
    expect(repoLineText('a/b.ts', undefined, 'other')).toBe('b.ts · other');
  });

  it('handles a detached checkout and a branch that is its own target', () => {
    expect(branchText({ branch: null, detached: true, target: 'main' })).toBe('detached → main');
    expect(branchText({ branch: 'main', detached: false, target: 'main' })).toBe('main');
  });
});

describe('tab labels', () => {
  it('tells two files of one name apart by their repository', () => {
    const labels = tabLabels([{ repoName: 'desktop-app', file: 'src/index.ts' }, { repoName: 'session-server', file: 'src/index.ts' }]);
    expect(labels.map((label) => [label.repo, label.name])).toEqual([['desktop-app', 'index.ts'], ['session-server', 'index.ts']]);
  });

  it('adds the folder only when two files of one repository share a name', () => {
    const labels = tabLabels([{ repoName: 'a', file: 'x/index.ts' }, { repoName: 'a', file: 'y/index.ts' }, { repoName: 'a', file: 'z/other.ts' }]);
    expect(labels.map((label) => label.name)).toEqual(['x/index.ts', 'y/index.ts', 'other.ts']);
    expect(labels[0]!.title).toBe('a · x/index.ts');
  });
});

describe('a file with no change', () => {
  it('is known from the listing first, then from an empty diff', () => {
    expect(isUnchangedFile('unchanged', 'diff')).toBe(true);
    expect(isUnchangedFile('modified', '')).toBe(false);
    expect(isUnchangedFile(undefined, '')).toBe(true);
    expect(isUnchangedFile('ignored', '')).toBe(true);
    expect(isUnchangedFile('ignored', '@@ -1 +1 @@')).toBe(false);
    expect(isUnchangedFile(undefined, '@@ -1 +1 @@')).toBe(false);
    expect(isUnchangedFile(undefined, undefined)).toBeUndefined();
  });

  it('is never counted among the changed files, so opening one cannot move the count', () => {
    const repos = [{ repoName: 'a', repoPath: '/a', files: [{ file: 'x.ts', type: 'modified' }, { file: 'y.ts', type: 'unchanged' }] }];
    const withOpened = [{ ...repos[0]!, files: [...repos[0]!.files, { file: 'w.ts', type: 'unchanged' }] }];
    expect(summarizeChanges(withOpened).files).toBe(summarizeChanges(repos).files);
    expect(summarizeChanges(repos).files).toBe(1);
  });
});

describe('open tabs', () => {
  const t = (file: string, repoName = 'a') => ({ repoName, file });
  it('never moves a tab that is opened again, and adds a new one at the end', () => {
    const row = [t('x'), t('y'), t('z')];
    expect(withTab(row, t('y'), 8).map((tab) => tab.file)).toEqual(['x', 'y', 'z']);
    expect(withTab(row, t('w'), 8).map((tab) => tab.file)).toEqual(['x', 'y', 'z', 'w']);
    expect(withTab(row, t('x', 'b'), 8).map((tab) => `${tab.repoName}:${tab.file}`)).toEqual(['a:x', 'a:y', 'a:z', 'b:x']);
  });
  it('lets go of the oldest when there are too many', () => {
    expect(withTab([t('1'), t('2'), t('3')], t('4'), 3).map((tab) => tab.file)).toEqual(['2', '3', '4']);
  });
});
