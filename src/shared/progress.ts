/**
 * @module shared/progress
 * How far the work in a workspace is. Every number comes from stored state, never from what an AI wrote.
 */

import type { InputRequest } from './screen.js';
import type { VerificationStatus } from '../types.js';

/** Where one milestone stands. Work loops back, so `reopened` is a state of its own. */
export type MilestoneState = 'done' | 'in_progress' | 'reopened' | 'blocked' | 'upcoming';

export interface MilestoneFact {
  id: string;
  title: string;
  state: MilestoneState;
  /** The last verification gate passed for the work as it stands. */
  verified: boolean;
  completedAt?: string;
  /** Present while the milestone is being redone after being finished. */
  reopen?: { at: string; reason: string; by: 'user' | 'agent' };
  /** Times this milestone has been reopened, including finished rework. */
  reopenCount: number;
  /** Milestones it depends on that are not finished. */
  waitingOn: string[];
  unblockCondition?: string;
  /** Why the milestone is blocked, in the words of whoever said so. Present only while it is blocked. */
  blockedReason?: string;
}

export interface MilestoneCounts {
  total: number;
  done: number;
  inProgress: number;
  reopened: number;
  blocked: number;
  upcoming: number;
}

export interface RepoChangeFact {
  repoName: string;
  files: number;
  additions: number;
  deletions: number;
  /** The repository could not be read, so its counts are not known. */
  unavailable?: boolean;
}

export interface ChangeFacts {
  repos: RepoChangeFact[];
  files: number;
  additions: number;
  deletions: number;
}

export interface VerificationFact {
  /** `never` when no verification has run. */
  status: VerificationStatus | 'never';
  verifiedAt?: string;
  durationMs?: number;
  /** Whether the code still matches what was verified. `unknown` when that cannot be checked. */
  freshness: 'fresh' | 'stale' | 'unknown';
}

export type ProgressSource = 'milestones' | 'questions' | 'changes' | 'verification';

export interface ProgressFacts {
  workspaceId: string;
  generatedAt: string;
  milestones: MilestoneFact[];
  counts: MilestoneCounts;
  currentMilestoneId?: string;
  /** The milestone to start next, by the plan's one rule; it may still wait for something. */
  nextMilestoneId?: string;
  /** Questions the AI asked that nobody has marked answered. These are the AI's own words. */
  openQuestions: InputRequest[];
  changes: ChangeFacts;
  verification: VerificationFact;
  /** Sources that could not be read. Their facts above are empty, not zero. */
  unavailable: Array<{ source: ProgressSource; reason: string }>;
}
