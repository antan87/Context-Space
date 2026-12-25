/**
 * @module core/commits/finish
 * Headless "finish a feature" engine shared by the CLI `finish` command, the
 * GUI server and the MCP `finish_workspace` tool. Checks verification evidence,
 * commits remaining changes, pushes branches, and surfaces a way to open a PR
 * for each repo (via `gh` when available, otherwise a compare URL). It never
 * promotes knowledge or deletes anything — those are interactive concerns
 * owned by the command.
 *
 * Git effects across repositories are not atomic. Every run is recorded in
 * workspace state as it goes, and a re-run resumes from the last safe point:
 * committed repos are clean, so they are pushed rather than committed again, and
 * a pull request that could not be opened is looked for before another is made.
 */

import { createHash } from 'node:crypto';

import { getWorkspaceStatusReport, type RepoStatusReport, type WorkspaceStatusReport } from './status.js';
import { commitWorkspace } from './commit.js';
import { redactRemoteUrl } from './workspace-git.js';
import { fetchDefaultBranch } from './merge-detection.js';
import { referenceRepoMessage } from '../workspace/edit-policy.js';
import {
  evaluateProgression,
  recordVerificationOverride,
  validateOverrideReason,
  type ProgressionDecision,
  type VerificationOverride,
} from '../plan/progression-policy.js';
import { loadWorkspaceState, mutateWorkspaceState } from '../workspace/workspace-state.js';
import { assertWorkspaceActive } from '../workspace/archive-guard.js';
import { loadFeatureConfig } from '../workspace/workspace.js';
import { captureRepositorySnapshot } from '../workspace/verify.js';
import { compareWithBase, headCommit, pushDestinations, pushRepo, remoteBranchHead, reviewedCommit } from '../../utils/multi-git.js';
import { detectGh, createPrWithGh, findPrWithGh, parseRemoteUrl, buildCompareUrl } from '../../utils/pr.js';
import type { FinishRecord, VerificationOverrideRecord } from '../../types.js';
import type { FinishReport, RepoFinishReport } from '../../shared/delivery.js';
export type { FinishReport, RepoFinishReport } from '../../shared/delivery.js';

/** Options for {@link finishWorkspace}. */
export interface FinishOptions {
  /** Commit message for any remaining dirty changes. */
  message?: string;
  /** Do not push after committing. */
  skipPush?: boolean;
  /** Attempt `gh pr create` when the GitHub CLI is installed and authenticated. */
  createPrs?: boolean;
  prTitle?: string;
  prBody?: string;
  /**
   * Finish even though verification evidence is missing, failed or stale.
   * The reason is recorded and returned; without it such a finish is refused.
   */
  override?: VerificationOverride;
  /** Report what would happen, including remote effects, without changing anything. */
  dryRun?: boolean;
  /**
   * What a dry run said was looked at (`reviewed`), by repository. When one is another state by now, or was not looked at,
   * the finish is refused before anything is done in any repository.
   */
  reviewed?: Record<string, string>;
}

/** Whether the branch still has commits the remote does not. */
function needsPush(repo: RepoStatusReport, committed: boolean): boolean {
  return committed || repo.ahead === null || (repo.ahead ?? 0) > 0;
}

/**
 * A repository as it can be looked at: its commit, its content with uncommitted changes, and where it goes. The base branch
 * is read from the remote first. When that fails, what is known here counts, marked as such.
 */
async function lookAt(repo: RepoStatusReport) {
  const baseRead = !repo.remoteUrl || await fetchDefaultBranch(repo.path, repo.defaultBranch) === null;
  const [snapshot, base, destinations] = await Promise.all([
    captureRepositorySnapshot(repo.path, { asCommitted: true }),
    compareWithBase(repo.path, repo.defaultBranch, repo.changedFiles.map((file) => file.path)),
    pushDestinations(repo.path),
  ]);
  const goesTo = createHash('sha256')
    .update(JSON.stringify([base?.baseSha ?? null, baseRead, repo.defaultBranch, repo.expectedBranch, destinations])).digest('hex');
  return { headSha: snapshot.headSha, base, baseRead, destinations, reviewed: [snapshot.headSha, snapshot.contentTree, goesTo].join('.') };
}

/** The commit and content in what a dry run said was looked at. */
function seenIn(reviewed: string): { headSha: string; contentTree: string } {
  const [headSha = '', contentTree = ''] = reviewed.split('.');
  return { headSha, contentTree };
}

/** The commit the branch is on here, whatever is checked out by now. */
const branchCommit = (repo: RepoStatusReport) => headCommit(repo.path, `refs/heads/${repo.expectedBranch}`);

/**
 * Pushes one commit to a branch: the same one each time, also when someone commits meanwhile. A push that failed may still
 * have arrived, when only its answer was lost, so every address it goes to is asked. When all have it, pushing again sends
 * nothing and lets this side know.
 */
async function pushAndCheck(repo: RepoStatusReport, commit: string): Promise<Pick<RepoFinishReport, 'pushed' | 'error' | 'pushUnknown'>> {
  const result = await pushRepo(repo.path, repo.expectedBranch, commit);
  if (result.success) return { pushed: true };
  const addresses = await pushDestinations(repo.path) ?? ['origin'];
  const there = await Promise.all(addresses.map(async (address) => {
    const head = await remoteBranchHead(repo.path, repo.expectedBranch, address).catch(() => undefined);
    return head === undefined ? 'unknown' : head === commit ? 'arrived' : 'missing';
  }));
  const arrived = there.filter((state) => state === 'arrived').length;
  const partly = arrived > 0 ? `${arrived} of ${there.length} addresses have it: ` : '';
  if (there.includes('missing')) return { pushed: false, error: `${partly}${result.message}` };
  if (there.includes('unknown')) {
    return { pushed: false, pushUnknown: true, error: `${partly}the push may have arrived, but the remote gives no answer: ${result.message}` };
  }
  await pushRepo(repo.path, repo.expectedBranch, commit);
  return { pushed: true };
}

/**
 * Why no pull request can be opened for a branch this run did not push, or null when it can. GitHub opens it for whatever the
 * branch holds there by now, which may be more than what is here.
 */
async function prBlocked(repo: RepoStatusReport, headSha: string | null): Promise<string | null> {
  try {
    return headSha && await remoteBranchHead(repo.path, repo.expectedBranch) === headSha ? null
      : 'the branch at the remote is not on the commit you have here. Bring them together, then finish again';
  } catch {
    return 'the remote gives no answer about the branch';
  }
}

/** Finds the branch's pull request, or opens one. After a failure it looks again: only the answer may have been lost. */
async function openPr(
  repo: RepoStatusReport, headSha: string | null, pushed: boolean, title: string, body: string,
): Promise<Pick<RepoFinishReport, 'prUrl' | 'prError'>> {
  const known = await findPrWithGh(repo.path, repo.expectedBranch, repo.defaultBranch, headSha);
  if (known?.url) return { prUrl: known.url };
  if (known?.error) return { prError: known.error };
  const blocked = pushed ? null : await prBlocked(repo, headSha);
  if (blocked) return { prError: blocked };
  const made = await createPrWithGh(repo.path, { base: repo.defaultBranch, head: repo.expectedBranch, title, body });
  if (made.url) return { prUrl: made.url };
  const after = await findPrWithGh(repo.path, repo.expectedBranch, repo.defaultBranch, headSha);
  return after?.url ? { prUrl: after.url } : { prError: made.error ?? 'the pull request could not be opened' };
}

const isOnRemote = (repo: RepoStatusReport) => repo.ahead === 0;
/** Work done directly on the default branch has nothing to compare it with. */
const takesPr = (repo: RepoStatusReport) => Boolean(repo.remoteUrl) && repo.expectedBranch !== repo.defaultBranch;

async function ghIsReady(wanted: boolean | undefined): Promise<boolean> {
  if (!wanted) return false;
  const gh = await detectGh();
  return gh.installed && gh.authenticated;
}

function toRecord(reports: RepoFinishReport[]): FinishRecord['repos'] {
  return reports.map(({ name, committed, commitHash, pushed, prUrl, compareUrl, skipped, error, pushUnknown, prError }) => ({
    name, committed, commitHash, pushed, prUrl, compareUrl, skipped, error, pushUnknown, prError,
  }));
}

/**
 * Runs the finish sequence: preflight → verification policy → commit dirty
 * repos → push → PR links → recheck. Read-only reference repos are never
 * touched. Repos on the wrong branch or in a detached-HEAD state are skipped
 * (never committed) so a stray checkout can't push to the wrong branch.
 *
 * @param workspacePath - Absolute path to the workspace directory.
 * @param options       - Finish options.
 * @throws If an override is supplied with an unacceptable reason.
 */
export async function finishWorkspace(
  workspacePath: string,
  options: FinishOptions = {},
): Promise<FinishReport> {
  if (options.override) {
    const invalid = validateOverrideReason(options.override.reason);
    if (invalid) throw new Error(invalid);
  }

  assertWorkspaceActive(await loadFeatureConfig(workspacePath), 'finish');

  const preflight = await getWorkspaceStatusReport(workspacePath);
  const policy = await evaluateProgression(workspacePath);
  const previous = (await loadWorkspaceState(workspacePath)).lastFinish;
  const resumedFrom = previous && (previous.status === 'running' || previous.status === 'partial')
    ? previous.status
    : undefined;

  /**
   * With several push addresses, git counts a branch as sent once one of them has it. A repository the last run could not
   * send everywhere is therefore pushed again. Where it already is, that sends nothing.
   */
  const stillToSend = async (repo: RepoStatusReport) => {
    const last = resumedFrom && previous?.repos.find((candidate) => candidate.name === repo.name);
    if (!last || last.pushed || !(last.error || resumedFrom === 'running')) return false;
    return ((await pushDestinations(repo.path))?.length ?? 0) > 1;
  };

  const reports = new Map<string, RepoFinishReport>();
  for (const repo of preflight.repos) {
    reports.set(repo.name, {
      name: repo.name,
      committed: false,
      pushed: false,
      branch: repo.expectedBranch,
      remoteUrl: repo.remoteUrl,
    });
  }

  // Repos we are allowed to act on: editable, on the expected branch, not detached.
  const actionable = preflight.repos.filter((r) => r.editable && r.onExpectedBranch && r.branch);
  for (const repo of preflight.repos) {
    if (actionable.includes(repo)) continue;
    const rep = reports.get(repo.name)!;
    rep.skipped = !repo.editable
      ? referenceRepoMessage(repo.name)
      : repo.branch
        ? `on branch "${repo.branch}", not the feature branch "${repo.expectedBranch}"`
        : 'detached HEAD';
  }

  const base = {
    workspacePath,
    branchName: preflight.branchName,
    preflight,
    policy,
    resumedFrom,
    ghUsed: false,
  };
  const safeToCleanupNow = (status: WorkspaceStatusReport) =>
    status.repos.filter((r) => r.editable).every((r) => !r.dirty && r.ahead === 0);

  // ── Verification policy ─────────────────────────────────────────────────
  if (!policy.ready && !options.override) {
    return {
      ...base,
      blocked: true,
      dryRun: Boolean(options.dryRun),
      repos: preflight.repos.map((r) => reports.get(r.name)!),
      safeToCleanup: false,
    };
  }

  // ── Dry run: preview every effect, change nothing ────────────────────────
  if (options.dryRun) {
    const canOpenPrs = !options.skipPush && await ghIsReady(options.createPrs);
    await Promise.all(actionable.map(async (repo) => {
      const rep = reports.get(repo.name)!;
      rep.wouldCommit = repo.dirty && Boolean(options.message?.trim());
      if (repo.dirty && !options.message?.trim()) rep.error = 'uncommitted changes and no commit message provided';
      rep.wouldPush = !options.skipPush && Boolean(repo.remoteUrl) && (needsPush(repo, Boolean(rep.wouldCommit)) || await stillToSend(repo));
      if (!repo.remoteUrl) rep.skipped = 'no remote configured';
      const remote = repo.remoteUrl ? parseRemoteUrl(repo.remoteUrl) : null;
      if (remote && repo.expectedBranch !== repo.defaultBranch) {
        rep.compareUrl = buildCompareUrl(remote, repo.defaultBranch, repo.expectedBranch) ?? undefined;
      }
      try {
        const { headSha, base: target, baseRead, destinations, reviewed } = await lookAt(repo);
        Object.assign(rep, { headSha, reviewed, baseBranch: repo.defaultBranch, changedFiles: repo.changedFiles.length });
        if (destinations) rep.remoteUrl = redactRemoteUrl(destinations[0]!);
        if (destinations && destinations.length > 1) rep.pushUrls = destinations.map(redactRemoteUrl);
        if (!baseRead) rep.baseUnread = true;
        if (target?.behind) rep.baseMoved = { commits: target.behind, files: target.files };
        if (canOpenPrs && takesPr(repo) && !rep.error && (rep.wouldPush || isOnRemote(repo)) && (rep.wouldCommit || target?.ahead !== 0)) {
          const known = await findPrWithGh(repo.path, repo.expectedBranch, repo.defaultBranch, rep.wouldCommit ? null : headSha);
          if (known.url) rep.prUrl = known.url;
          else if (known.error) rep.prError = known.error;
          else {
            const blocked = rep.wouldPush ? null : await prBlocked(repo, headSha);
            if (blocked) rep.prError = blocked;
            else rep.wouldOpenPr = true;
          }
        }
      } catch (error) {
        rep.error ??= `its state cannot be read: ${error instanceof Error ? error.message : String(error)}`;
      }
    }));
    return {
      ...base,
      blocked: false,
      dryRun: true,
      repos: preflight.repos.map((r) => reports.get(r.name)!),
      safeToCleanup: false,
    };
  }

  // ── Still what was looked at? Asked for every repo before anything is done in one ──
  const shownAddresses = new Map<string, string[] | null>();
  if (options.reviewed) {
    const { reviewed } = options;
    // A repository that was looked at and can no longer be finished, as on another branch, has changed too.
    const names = new Set([...actionable.map((repo) => repo.name), ...Object.keys(reviewed)]);
    const same = await Promise.all([...names].map(async (name) => {
      const repo = actionable.find((candidate) => candidate.name === name);
      const now = repo && await lookAt(repo).catch(() => null);
      if (now) shownAddresses.set(name, now.destinations);
      return Boolean(now) && now?.reviewed === reviewed[name];
    }));
    const changedSince = [...names].filter((_, i) => !same[i]);
    if (changedSince.length > 0) {
      return { ...base, blocked: true, changedSince, dryRun: false, repos: preflight.repos.map((r) => reports.get(r.name)!), safeToCleanup: false };
    }
  }

  const override = options.override && !policy.ready
    ? await recordVerificationOverride(workspacePath, options.override, policy)
    : undefined;

  const startedAt = new Date().toISOString();
  const persist = (status: FinishRecord['status'], safeToCleanup = false) =>
    mutateWorkspaceState(workspacePath, (state) => {
      state.lastFinish = {
        startedAt,
        completedAt: status === 'running' ? undefined : new Date().toISOString(),
        status,
        repos: toRecord(preflight.repos.map((r) => reports.get(r.name)!)),
        override,
        safeToCleanup,
      };
    });
  await persist('running');
  const sent = new Map<string, string>();

  // ── Commit dirty, actionable repos ──────────────────────────────────────
  const dirtyActionable = actionable.filter((r) => r.dirty);
  if (dirtyActionable.length > 0) {
    if (!options.message || !options.message.trim()) {
      for (const r of dirtyActionable) {
        reports.get(r.name)!.error = 'uncommitted changes and no commit message provided';
      }
    } else {
      try {
        const commitReport = await commitWorkspace(workspacePath, options.message, {
          noPush: true, // push is handled uniformly below
          repos: dirtyActionable.map((r) => r.name),
        });
        for (const c of commitReport.repos) {
          const rep = reports.get(c.name)!;
          rep.committed = c.committed;
          rep.commitHash = c.commitHash || undefined;
          if (!c.success) rep.error = c.message;
        }
        for (const s of commitReport.skipped) reports.get(s.name)!.skipped = s.reason;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        for (const r of dirtyActionable) reports.get(r.name)!.error = message;
      }
    }
    await persist('running');
  }

  // ── Push actionable repos with a remote ─────────────────────────────────
  for (const repo of actionable) {
    const rep = reports.get(repo.name)!;
    if (rep.error || rep.skipped) continue;
    if (!repo.remoteUrl) {
      rep.skipped = 'no remote configured';
      continue;
    }
    if (options.skipPush) continue;

    // Push when we committed, when the branch is ahead, or when it was never pushed.
    if (needsPush(repo, rep.committed) || await stillToSend(repo)) {
      // Someone (an agent, too) can edit, commit or change the push address while the repositories before this one are sent.
      const lookedAt = options.reviewed?.[repo.name];
      const commit = lookedAt ? await reviewedCommit(repo.path, seenIn(lookedAt), rep.committed) : await branchCommit(repo);
      if (!commit && !lookedAt) rep.error = 'the commit to push cannot be read, so nothing was pushed';
      else if (!commit) rep.error = 'its content is no longer what you looked at, so nothing was pushed. Preview again to see it';
      else if (lookedAt && JSON.stringify(await pushDestinations(repo.path)) !== JSON.stringify(shownAddresses.get(repo.name))) {
        rep.error = 'it is no longer pushed to where you looked at, so nothing was pushed. Preview again to see it';
      } else {
        Object.assign(rep, await pushAndCheck(repo, commit));
        sent.set(repo.name, commit);
      }
      await persist('running');
    }
  }

  // ── PR links ────────────────────────────────────────────────────────────
  // Without a push there is nothing new to open one for.
  const ghUsed = !options.skipPush && await ghIsReady(options.createPrs);

  for (const repo of actionable) {
    const rep = reports.get(repo.name)!;
    if (!repo.remoteUrl || rep.error) continue;
    if (!takesPr(repo)) continue;

    const remote = parseRemoteUrl(repo.remoteUrl);
    if (remote) {
      rep.compareUrl = buildCompareUrl(remote, repo.defaultBranch, repo.expectedBranch) ?? undefined;
    }

    // Also when an earlier run pushed it: that run may have stopped before the pull request.
    if (!ghUsed || rep.skipped || !(rep.pushed || (!rep.committed && isOnRemote(repo)))) continue;
    const target = await compareWithBase(repo.path, repo.defaultBranch);
    if (target?.ahead === 0) continue;
    const headSha = sent.get(repo.name) ?? await branchCommit(repo);
    Object.assign(rep, await openPr(repo, headSha, rep.pushed, options.prTitle?.trim() || repo.expectedBranch, options.prBody ?? ''));
    await persist('running');
  }

  // ── Recheck to decide whether cleanup is safe ───────────────────────────
  const after = await getWorkspaceStatusReport(workspacePath);
  // An error counts too: with several push addresses, git shows a branch as sent when only one has it.
  const safeToCleanup = safeToCleanupNow(after) && ![...reports.values()].some((r) => r.error);
  const failed = [...reports.values()].some((r) => r.error || r.prError);
  await persist(failed ? 'partial' : 'completed', safeToCleanup);

  return {
    ...base,
    blocked: false,
    dryRun: false,
    override,
    repos: preflight.repos.map((r) => reports.get(r.name)!),
    ghUsed,
    safeToCleanup,
  };
}
