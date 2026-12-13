import type { RepoAccess, WorkspaceRepository } from '../../types.js';

/**
 * Which repositories the Review panel is showing, and how each is described. One list feeds the file tree, the tabs, the line above
 * the open file and the "2 repos" count, so they cannot disagree: the repositories are the ones the change listing returned, and the
 * branch, target and worktree come from the live repository state under the same name.
 */
export interface ScopeRepo {
  name: string;
  /** The branch the work is on; null when it is not known or the checkout is detached. */
  branch: string | null;
  detached: boolean;
  /** The branch the work goes to. */
  target: string | null;
  /** 'worktree' for an editable copy, 'read-only' for a reference. Null when unknown. */
  place: 'worktree' | 'read-only' | null;
}

/** A branch as people write it: never `refs/heads/…` or `refs/remotes/…`. */
export function plainBranch(name: string | null | undefined): string | null {
  if (!name) return null;
  const plain = name.replace(/^refs\/(?:heads|remotes)\//, '').trim();
  return plain || null;
}

const placeOf = (access: RepoAccess | undefined): ScopeRepo['place'] => (access === undefined ? null : access === 'reference' ? 'read-only' : 'worktree');

export function buildRepoScope(listed: readonly { repoName: string }[], live: readonly WorkspaceRepository[] | undefined): ScopeRepo[] {
  return listed.map(({ repoName }) => {
    const state = live?.find((repo) => repo.name === repoName);
    return {
      name: repoName,
      branch: plainBranch(state?.branch),
      detached: Boolean(state && !state.branch),
      target: plainBranch(state?.baseBranch),
      place: placeOf(state?.access),
    };
  });
}

/** `keep-draft → main`, `main` when both are the same, `detached → main` for a detached checkout; empty when nothing is known. */
export function branchText(repo: Pick<ScopeRepo, 'branch' | 'detached' | 'target'>): string {
  const from = repo.detached ? 'detached' : repo.branch;
  if (from && repo.target && from !== repo.target) return `${from} → ${repo.target}`;
  return from ?? repo.target ?? '';
}

/** `desktop-app · keep-draft → main · worktree` */
export function repoDescription(repo: ScopeRepo): string {
  return [repo.name, branchText(repo), repo.place].filter(Boolean).join(' · ');
}

/** The line above the open file: `draftStore.ts · desktop-app · keep-draft → main · worktree`. */
export function repoLineText(file: string, repo: ScopeRepo | undefined, repoName: string): string {
  const name = file.split('/').at(-1) ?? file;
  return [name, repo ? repoDescription(repo) : repoName].join(' · ');
}

/**
 * The repo line in three parts that read the same as `repoLineText` when put together: what never shrinks (file, repository), the name of the
 * branch worked on (the one part that may be shortened, its whole name in a tooltip), and what follows (`→ main · worktree`).
 */
export function repoLineParts(file: string, repo: ScopeRepo | undefined, repoName: string): { head: string; branch: string; tail: string } {
  const full = repoLineText(file, repo, repoName);
  const from = repo ? (repo.detached ? 'detached' : repo.branch) : undefined;
  if (!repo || !from) return { head: full, branch: '', tail: '' };
  const start = full.indexOf(` · ${from}`, (file.split('/').at(-1) ?? file).length + repo.name.length);
  if (start < 0) return { head: full, branch: '', tail: '' };
  const at = start + 3;
  return { head: full.slice(0, at), branch: from, tail: full.slice(at + from.length) };
}

export const repoCountText = (count: number): string => `${count} ${count === 1 ? 'repo' : 'repos'}`;

export interface TabFile { repoName: string; file: string }
export interface TabLabel {
  /** The repository, in small text above the name. */
  repo: string;
  /** The file name; with its folder when another open file in the same repository has the same name. */
  name: string;
  /** The whole path, for a tooltip. */
  title: string;
}

/** The labels of the open files' tabs. Two files with one name in different repositories differ by the repository line. */
export function tabLabels(tabs: readonly TabFile[]): TabLabel[] {
  const base = (file: string) => file.split('/').at(-1) ?? file;
  return tabs.map((tab) => {
    const twin = tabs.some((other) => other !== tab && other.repoName === tab.repoName && other.file !== tab.file && base(other.file) === base(tab.file));
    const parts = tab.file.split('/');
    const name = twin && parts.length > 1 ? `${parts.at(-2)}/${parts.at(-1)}` : base(tab.file);
    return { repo: tab.repoName, name, title: `${tab.repoName} · ${tab.file}` };
  });
}

/**
 * Whether the open file has no uncommitted change. The listing says so when it has the file; when it has not (a file opened by name
 * from a listing of changes only), an empty diff does. Unknown until one of them has answered.
 */
export function isUnchangedFile(listedType: string | undefined, diff: string | undefined): boolean | undefined {
  // A row of `ignored` is the one the tree adds for a file opened by name that the listing leaves out: it says nothing about changes.
  if (listedType !== undefined && listedType !== 'ignored') return listedType === 'unchanged';
  if (diff === undefined) return undefined;
  return diff.trim().length === 0;
}

/**
 * The open files after opening one: a file already open keeps its place in the row (its tab is refreshed, never moved), a new one goes at
 * the end, and when there are more than `max` the one opened longest ago, other than the one just opened, lets go.
 */
export function withTab<T extends TabFile>(tabs: readonly T[], next: T, max: number): T[] {
  const index = tabs.findIndex((tab) => tab.repoName === next.repoName && tab.file === next.file);
  if (index >= 0) return tabs.map((tab, position) => (position === index ? next : tab));
  const all = [...tabs, next];
  return all.length > max ? all.slice(all.length - max) : all;
}
