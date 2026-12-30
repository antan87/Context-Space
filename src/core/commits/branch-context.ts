/**
 * @module core/commits/branch-context
 * Where a repository stands: its branch, the remote it goes to, that branch's pull requests, and the branch it goes into.
 * The Board's list of commits and the pull request view both read it here.
 */

import { getIsolatedRepo } from '../../utils/feature.js';
import { detectDefaultBranch } from '../../utils/git.js';
import { askGit as git, askGitState, gitStateFingerprint } from '../../utils/git-state.js';
import { formatRemoteRepo, parseRemoteUrl, resolvePreferredRemoteUrl, type ForgeKind } from '../../utils/pr.js';
import type { Feature } from '../../types.js';
import { listBranchPullRequestsState, type BranchPullRequest, sortPullRequestsForDisplay } from './merge-detection.js';

/** Any ref for a branch name (this remote, `origin`, then local): enough to NAME a base, never to compute a PR range from. */
async function branchRefExistsAnywhere(repoPath: string, remoteName: string | null, branchName: string): Promise<boolean> {
  const candidates = [
    ...(remoteName ? [`refs/remotes/${remoteName}/${branchName}`] : []),
    `refs/remotes/origin/${branchName}`,
    `refs/heads/${branchName}`,
  ];
  for (const ref of candidates) {
    if ((await git(repoPath, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`])).ok) return true;
  }
  return false;
}

/** A repository's branch, its remote, that branch's pull requests and the branch it goes into. */
export async function resolveRepoBranchContext(
  repoPath: string,
  repoName: string,
  feature: Feature | null,
  refresh: boolean,
  prWaitMs: number,
): Promise<{
  branch: string | null;
  remoteName: string | null;
  remoteRepo: string | null;
  /** The remote's host kind, such as github; null without a remote. */
  remoteKind: ForgeKind | null;
  parsedRemote?: ReturnType<typeof parseRemoteUrl>;
  remoteUrl?: string | null;
  sortedPrs: BranchPullRequest[];
  prsPending: boolean;
  prsStale: boolean;
  /** When GitHub gave {@link sortedPrs} (ms); absent when none were read yet. */
  prsSeenAt?: number;
  /** True when GitHub was asked and did not answer, with nothing read before. */
  prsFailed?: true;
  hasCached: boolean;
  base: string | null;
}> {
  const fingerprint = await gitStateFingerprint(repoPath);
  const [symRes, remotesRes] = await Promise.all([
    askGitState(repoPath, ['symbolic-ref', '--short', '-q', 'HEAD'], fingerprint),
    askGitState(repoPath, ['remote'], fingerprint),
  ]);
  const branch = symRes.ok && symRes.stdout.trim() ? symRes.stdout.trim() : null;
  const remotes = remotesRes.ok ? remotesRes.stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean) : [];

  let branchRemoteName = '';
  if (branch) {
    const cfgRemote = await askGitState(repoPath, ['config', '--get', `branch.${branch}.remote`], fingerprint);
    if (cfgRemote.ok) branchRemoteName = cfgRemote.stdout.trim();
  }
  const remoteName = branchRemoteName && branchRemoteName !== '.' && remotes.includes(branchRemoteName)
    ? branchRemoteName
    : remotes.includes('origin')
      ? 'origin'
      : remotes[0] ?? null;

  let remoteUrl: string | null = null;
  let remoteRepo: string | null = null;
  let remoteKind: ForgeKind | null = null;
  if (remoteName) {
    const cfgUrl = await askGitState(repoPath, ['config', '--get', `remote.${remoteName}.url`], fingerprint);
    remoteUrl = await resolvePreferredRemoteUrl(cfgUrl.ok ? cfgUrl.stdout : '', async () => {
      const effective = await askGitState(repoPath, ['remote', 'get-url', remoteName], fingerprint);
      return effective.ok ? effective.stdout : null;
    });
    const parsedRemote = remoteUrl ? parseRemoteUrl(remoteUrl) : null;
    remoteRepo = formatRemoteRepo(parsedRemote);
    remoteKind = parsedRemote?.kind ?? null;
  }

  const prState = branch && remoteUrl
    ? await listBranchPullRequestsState(repoPath, branch, remoteUrl, { refresh, waitMs: prWaitMs })
    : { prs: [], pending: false, hasCached: false, stale: false, seenAt: undefined, failed: undefined };
  const sortedPrs = sortPullRequestsForDisplay(prState.prs);
  const prsPending = prState.pending;
  const hasCached = prState.hasCached;
  const prsStale = prState.stale;

  let base: string | null = null;
  if (branch) {
    const isolated = feature ? (getIsolatedRepo(feature, repoName) ?? getIsolatedRepo(feature, repoPath)) : undefined;
    const isolatedBase = isolated?.baseBranch?.trim() || null;
    const prBase = sortedPrs.find((p) => p.baseRefName && p.baseRefName !== branch)?.baseRefName ?? null;
    let candidateBase = (isolatedBase && isolatedBase !== branch ? isolatedBase : null)
      ?? prBase;

    if (!candidateBase) {
      const detected = await detectDefaultBranch(repoPath).catch(() => null);
      if (detected && detected !== branch && await branchRefExistsAnywhere(repoPath, remoteName, detected)) {
        candidateBase = detected;
      }
    }
    if (!candidateBase) {
      const upstream = await git(repoPath, ['rev-parse', '--symbolic-full-name', '@{u}']);
      if (upstream.ok) {
        const sym = upstream.stdout.trim();
        const remotePrefix = remoteName ? `refs/remotes/${remoteName}/` : null;
        const stripped = remotePrefix && sym.startsWith(remotePrefix)
          ? sym.slice(remotePrefix.length)
          : sym.startsWith('refs/remotes/')
            ? sym.replace(/^refs\/remotes\/[^/]+\//, '')
            : null;
        if (stripped && stripped !== branch) {
          candidateBase = stripped;
        }
      }
    }
    base = candidateBase && candidateBase !== branch ? candidateBase : null;
  }

  return { branch, remoteName, remoteRepo, remoteKind, remoteUrl, parsedRemote: remoteUrl ? parseRemoteUrl(remoteUrl) : null, sortedPrs, prsPending, prsStale, ...(prState.seenAt !== undefined ? { prsSeenAt: prState.seenAt } : {}), ...(prState.failed ? { prsFailed: true as const } : {}), hasCached, base };
}
