/**
 * @module shared/delivery
 * The repositories of a workspace on their way out: whether they are up to date, may be edited, are checked, and are finished.
 */

import type { FinishRecord, VerificationOverrideRecord } from '../types.js';

export type FreshnessStatus =
  | 'up-to-date'
  | 'behind'
  | 'ahead'
  | 'diverged'
  | 'untracked'
  | 'offline'
  | 'error';

export interface RepoFreshness {
  /** Absolute path to the repository. */
  repoPath: string;
  /** Repository name (directory basename). */
  repoName: string;
  /** The branch inspected. */
  branch: string;
  /** The repository's detected default branch. */
  defaultBranch: string;
  /** Remote tracking branch ref, e.g. 'origin/main' or 'upstream/main', or null if untracked. */
  trackingBranch: string | null;
  /** The name of the remote, e.g. 'origin' or 'upstream', or null. */
  remoteName: string | null;
  /** Whether the repository has at least one remote configured. */
  hasRemote: boolean;
  /** Whether the working tree is clean (no uncommitted or untracked changes). */
  isClean: boolean;
  /** Number of commits local is ahead of tracking branch. */
  ahead: number;
  /** Number of commits local is behind tracking branch. */
  behind: number;
  /** Classified freshness status. */
  status: FreshnessStatus;
  /** Human-readable status message. */
  message: string;
  /** Error detail if an error occurred during fetch or inspection. */
  error?: string;
}

export type FastForwardStatus =
  | 'up-to-date'
  | 'fast-forwarded'
  | 'ahead'
  | 'dirty'
  | 'diverged'
  | 'untracked'
  | 'offline'
  | 'error';

export interface FastForwardResult {
  success: boolean;
  repoPath: string;
  repoName: string;
  branch: string;
  status: FastForwardStatus;
  message: string;
  ahead: number;
  behind: number;
  error?: string;
}

/** How a repository is attached to a workspace. */
export type RepoAccess =
  /** An attached checkout the workspace may read but never change. */
  | 'reference'
  /** A reference repository prepared for editing in its own worktree. */
  | 'isolated'
  /** A worktree created with the workspace (worktree mode). */
  | 'worktree';

export interface IsolateRepoResult {
  repoName: string;
  sourcePath: string;
  worktreePath: string;
  branchName: string;
  baseBranch: string;
  alreadyIsolated: boolean;
}

/** What {@link isolateWorkspaceRepo} would do, computed without changing anything. */
export interface IsolationPlan extends IsolateRepoResult {
  /**
   * Reasons isolation cannot proceed (path or branch collisions, a missing
   * base). Isolation refuses to start while any are present, so a collision
   * never leaves a half-created worktree or touches the source checkout.
   */
  conflicts: string[];
}

/** A single changed file with its porcelain status code. */
export interface RepoStatusFile {
  /** Two-character porcelain code, e.g. ' M', 'A ', '??'. */
  code: string;
  /** Path relative to the repo root. */
  path: string;
}

/** A file collision or concurrent modification detected on disk. */
export interface FileCollision {
  filePath: string;
  code: string;
  lastCommittedBy?: string;
  lastCommitSha?: string;
  lastCommitMessage?: string;
  lastCommitDate?: string;
  collisionHint?: string;
}

/** Full status for a single repo in a workspace. */
export interface RepoStatusReport {
  name: string;
  path: string;
  /** Current branch, or `null` when the repo is in a detached-HEAD state. */
  branch: string | null;
  /** Live HEAD commit identity. */
  headSha?: string | null;
  /** The feature branch the workspace expects every repo to be on. */
  expectedBranch: string;
  onExpectedBranch: boolean;
  dirty: boolean;
  changedFiles: RepoStatusFile[];
  /** Commits ahead of origin, or `null` when the branch was never pushed. */
  ahead: number | null;
  /** Commits behind origin, or `null` when the branch was never pushed. */
  behind: number | null;
  remoteUrl: string | null;
  defaultBranch: string;
  /** How the repo is attached: a read-only reference, or an editable worktree. */
  access: RepoAccess;
  /** Whether workspace operations may change this repo. */
  editable: boolean;
  /** The user's own checkout the repo came from. */
  sourcePath: string;
  /** Concurrent modifications or collisions detected for modified files. */
  collisions?: FileCollision[];
  collisionWarning?: string;
}

/** Aggregate workspace status. */
export interface WorkspaceStatusReport {
  workspacePath: string;
  branchName: string;
  repos: RepoStatusReport[];
  /** True when no repo has working-tree changes. */
  allClean: boolean;
  /** True when every repo is pushed (ahead === 0). A never-pushed branch counts as NOT pushed. */
  allPushed: boolean;
  /** True when file collisions or concurrent modifications are detected. */
  hasCollisions?: boolean;
  /** Actionable warning advising coordination when concurrent changes occur. */
  collisionWarning?: string;
}

/** The standing of one repository's verification evidence. */
export type EvidenceState =
  | 'passed'
  /** Passed on uncommitted content that is still exactly what was tested. */
  | 'passed-dirty'
  /** No test command was found for content that is unchanged since. */
  | 'no-tests'
  | 'missing'
  | 'failed'
  | 'timed-out'
  /** The content changed after it was verified (edits, commits, branch switch). */
  | 'stale'
  /** The current repository state could not be read. */
  | 'unreadable';

/** Evidence for one repository. */
export interface RepoEvidence {
  name: string;
  state: EvidenceState;
  ready: boolean;
  /** One sentence a person can act on. */
  detail: string;
  verifiedAt?: string;
  command?: string;
}

/** Something in PLAN.md named in the decision. */
export interface PlanFinishItem {
  /** Its key in PLAN.md. */
  id: string;
  /** Its words: "Reports export to CSV". */
  label: string;
  status: string;
  /** Kept for older readers: nothing in PLAN.md waits by name. */
  heldUpBy: string[];
}

/** The policy decision for a workspace. */
export interface ProgressionDecision {
  /** True when every editable repository has fresh, acceptable evidence and every checkpoint is ticked. */
  ready: boolean;
  repos: RepoEvidence[];
  /** What the plan still has open: what stops finishing, and what only warns. */
  plan: { blocking: PlanFinishItem[]; open: PlanFinishItem[] };
  /** Human-readable reasons the decision is not ready; empty when ready. */
  blockers: string[];
  /** Open plan items that do not stop finishing, in words. */
  warnings: string[];
}

/** Per-repo finish outcome. */
export interface RepoFinishReport {
  name: string;
  committed: boolean;
  commitHash?: string;
  pushed: boolean;
  /** Branch the repo is expected to finish on. */
  branch: string;
  remoteUrl: string | null;
  /** Dry run: every address a push goes to, when there is more than one. */
  pushUrls?: string[];
  /** PR URL created via `gh`, when available. */
  prUrl?: string;
  /** Compare/create-PR URL to open in a browser (fallback and default path). */
  compareUrl?: string;
  /** Set when the repo was intentionally skipped (reference, wrong branch, no remote, …). */
  skipped?: string;
  /** Set when an operation failed for this repo. */
  error?: string;
  /** The push gave no answer and the remote could not be asked: it may have arrived. Finishing again finds out. */
  pushUnknown?: boolean;
  /** The branch is on the remote, but its pull request could not be opened. Finishing again tries only that. Dry run: it is not known whether there is one. */
  prError?: string;
  /** Dry run: the exact state that was looked at. Finish takes it back, and refuses when the repository is another one by then. */
  reviewed?: string;
  /** Dry run: the commit the branch is on. */
  headSha?: string;
  /** Dry run: how many files have uncommitted changes. */
  changedFiles?: number;
  /** Dry run: the branch the work goes to. */
  baseBranch?: string;
  /** Dry run: what the base branch got that this branch does not have, and which of the files changed here it touched, when that can be told. */
  baseMoved?: { commits: number; files?: string[] };
  /** Dry run: the remote gave no answer about the base branch, so it may have more than is shown. */
  baseUnread?: boolean;
  /** Dry run: whether a pull request would be opened. An open one is in `prUrl`. */
  wouldOpenPr?: boolean;
  /** Dry run: whether the remaining changes would be committed. */
  wouldCommit?: boolean;
  /** Dry run: whether the branch would be pushed. */
  wouldPush?: boolean;
}

/** Aggregate finish report. */
export interface FinishReport {
  workspacePath: string;
  branchName: string;
  preflight: WorkspaceStatusReport;
  /** The verification policy decision this run was checked against. */
  policy: ProgressionDecision;
  /**
   * True when the policy refused the finish and nothing was changed. Supply a
   * reasoned override, or verify again, to proceed.
   */
  blocked: boolean;
  /** The repositories that changed after they were looked at. Nothing was done in any of them. */
  changedSince?: string[];
  /** The override this run proceeded under, if any. */
  override?: VerificationOverrideRecord;
  /** True when this was a dry run; nothing was changed. */
  dryRun: boolean;
  /** Status of the previous finish run when it had not completed. */
  resumedFrom?: FinishRecord['status'];
  repos: RepoFinishReport[];
  /** True when `gh` was used to create PRs. */
  ghUsed: boolean;
  /** True when, after finishing, every editable repo is clean and pushed. */
  safeToCleanup: boolean;
}

/** What archiving a workspace will do, or did, as the archive dialog reads it. */
/** Mirrors ArchiveReport in src/workspaces/archive.ts (the fields this dialog shows). */
export interface ArchivePreview {
  workspaceId: string;
  alreadyArchived: boolean;
  ready: boolean;
  blockers: string[];
  repos: Array<{
    name: string;
    action: 'remove-worktree' | 'already-removed' | 'untouched' | 'blocked';
    reason: string;
    branchState: string;
    headSha: string | null;
  }>;
  kept: string[];
  notes: string[];
  errors: string[];
  archived: boolean;
  branches: Array<{
    repo: string;
    branch: string;
    local: 'delete' | 'keep' | 'absent';
    remote: 'delete' | 'keep' | 'absent' | 'not-requested' | 'not-checked';
    reason: string;
  }>;
}
