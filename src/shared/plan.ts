/**
 * @module shared/plan
 * The plan and its history, and what is new since a person last looked.
 */

import type { ForgeKind } from './commits.js';
import type { KnowledgeEntryType, PlanEvidence } from '../types.js';
import type { LineNote } from './board.js';
import type { RoadHeld } from './roads.js';

export interface PlanHistoryEntry {
  at: string;
  /** `user`, `agent`, or the AI tool's name, for example `claude`. */
  by: string;
  action: string;
  note?: string;
}

export interface PlanChangeEntry extends PlanHistoryEntry {
  itemId: string;
  label: string;
}

export type PlanItemKind = 'checkpoint' | 'step' | 'decision';

/** One thing that changed in the plan, as the log keeps it. */
export interface PlanFileChange {
  at: string;
  /** `user`, an AI tool's name, `contextspace`, or `file` when someone edited PLAN.md itself. */
  by: string;
  action: 'added' | 'removed' | 'ticked' | 'unticked' | 'answered';
  kind: PlanItemKind;
  key: string;
  text: string;
  note?: string;
}

/** Who said which step is being worked on, and when. */
export interface PlanNow { key: string; by: string; at: string }

export interface DraftChange {
  kind: 'add' | 'remove' | 'reword' | 'edit' | 'move';
  label: string;
  before?: string;
  after?: string;
  conflict: boolean;
  confirm: boolean;
}

export interface DraftPreview {
  digest: string;
  revision: number;
  dbId: string;
  token: string;
  baseKnown: boolean;
  changes: DraftChange[];
  matched: string[];
}

export interface WorkspaceNeeds {
  workspaceId: string;
  /** The newest question the AI asked in the chat and still waits on, when the plan does not hold it already. */
  chatQuestion?: { message: string; timestamp: string; harness: string; options?: string[] };
  /**
   * The plan's decisions for the user, oldest first, each by its key. What each holds up is its open checkpoint;
   * `detail` carries why it is asked and its suggested answers; `waiting` says the AI asked it in the chat and waits
   * there for the answer.
   */
  questions: Array<{ id: string; title: string; holdsUp: string[]; detail?: string; askedBy?: string; at: string; waiting?: true; rev?: number; dbId?: string }>;
  /** Changes to the plan the user wants to be asked about first, oldest first. They are made when the user says yes. */
  proposals: Array<RoadHeld & { dbId: string }>;
  /** Open checkpoints whose last check failed. */
  failedChecks: Array<{ id: string; title: string; at?: string }>;
  /** Checkpoints an AI ticked lately, newest first. */
  closedByAi: Array<{ id: string; title: string; action: string; by: string; at: string; note?: string }>;
  /** The open step someone said they work on, in the last day. */
  now?: string;
  /** The checkpoint being worked on, and the one after it. */
  current?: { id: string; title: string };
  next?: { id: string; title: string; waitsFor: string[] };
  /** An AI said that the goal of the workspace is reached, and the user has not gone on since. */
  goal?: GoalReached;
}

/** What an AI says when the goal of its workspace is reached. */
export interface GoalReached {
  summary: string;
  /** What was not tried, or is left for later. */
  caveats?: string;
  by: string;
  at: string;
}

export type PullRequestState = 'OPEN' | 'MERGED' | 'CLOSED';

export type IncomingState =
  | 'ok'
  | 'checking'
  | 'sign-in'
  | 'offline'
  | 'busy'
  | 'no-remote'
  | 'no-upstream'
  | 'error';

export interface IncomingHost {
  kind: ForgeKind;
  name: string;
}

export interface NewsDocument {
  name: string;
  kind: 'html' | 'markdown' | 'text' | 'pdf' | 'image' | 'video' | 'download';
  /** `added` when the reader's record does not list it; `changed` when it does or when that cannot be told. */
  change: 'added' | 'changed';
  at: string;
}

export interface NewsKnowledge {
  id: string;
  title: string;
  date: string | null;
  type: KnowledgeEntryType | null;
}

export interface NewsPullRequest {
  number: number;
  title: string;
  state: PullRequestState;
  url: string;
}

export interface NewsCommit {
  sha: string;
  author: string;
  subject: string;
  at: string;
  firstBodyLine?: string;
  /** Ids of the plan items the commit names with `Plan-Step:` trailers. */
  steps?: string[];
  fileCount?: number;
  pushed?: boolean;
  prNumber?: number;
  onBase?: true;
}

/** One repository's commits, or why they could not be read. */
export interface NewsRepo {
  repo: string;
  /** `owner/repo` from the repository's remote URL, when parsed (only set by `recentCommits`). */
  remoteRepo?: string | null;
  /** Exact count off the base and outside all remote refs. Null when the base cannot be resolved. */
  unpushedBranchCommits?: number | null;
  /** Current branch name, or `null` when detached (only set by `recentCommits`). */
  branch?: string | null;
  /** Distinct target/base branch when known and different from {@link branch} (only set by `recentCommits`). */
  base?: string | null;
  /** Pull requests whose head branch matches {@link branch} (only set by `recentCommits` when non-empty). */
  pullRequests?: NewsPullRequest[];
  /** True when `gh` PR lookup exceeded the bounded wait and continues resolving asynchronously. */
  prsPending?: true;
  /** True when the last `gh` PR refresh failed and the PRs shown are the last good ones. */
  prsStale?: true;
  /** Full SHA of each commit that is not in HEAD yet (already fetched) but lies in an open PR's range, to that PR's number. */
  incomingPrs?: Record<string, number>;
  /** Newest first. */
  commits: NewsCommit[];
  /** How many more there are than listed; with `moreAtLeast`, at least that many. */
  more: number;
  moreAtLeast?: true;
  /** One line saying why the repository could not be read. */
  problem?: string;
}

export interface NewsSection<T> {
  items: T[];
  /** How many more there are than listed. */
  more: number;
}

export interface NewsIncomingGroup {
  author: string;
  count: number;
  newestSha: string;
  newestAt: string;
  subject: string;
}

export interface PlanFileStep {
  key: string;
  /** The item's revision, from a workspace moved to its database. */
  rev?: number;
  text: string;
  done: boolean;
  /** The key of the step it is nested under: that step is a heading for it. */
  parent?: string;
  /** The other lines under it (often the person's own words), as Markdown. */
  detail?: string;
}

export interface PlanFileDecision {
  key: string;
  /** The item's revision, from a workspace moved to its database. */
  rev?: number;
  question: string;
  done: boolean;
  answer?: string;
  suggested: string[];
  ifNoAnswer?: string;
  detail?: string;
  /** The checkpoint it holds up. */
  checkpoint?: string;
}

export interface PlanFileCheckpoint {
  key: string;
  /** The item's revision, from a workspace moved to its database. */
  rev?: number;
  title: string;
  done: boolean;
  /** The command that proves it; `null` for the workspace's own checks; missing without a check. */
  check?: string | null;
  proof?: PlanEvidence;
  outcome?: string;
  detail?: string;
  steps: PlanFileStep[];
  decisions: PlanFileDecision[];
}

/** The plan as the app shows it (GET /api/workspace/:id/plan). */
export interface PlanFileView {
  file: string;
  /** `store`: an older plan, shown as the PLAN.md it becomes on the first change. */
  source: 'file' | 'store' | 'none';
  title: string;
  intro: string;
  sections: Array<{ heading: string; body: string }>;
  checkpoints: PlanFileCheckpoint[];
  steps: PlanFileStep[];
  decisions: PlanFileDecision[];
  /** The keys of the decisions that wait for the user's answer. */
  waiting: string[];
  changes: PlanFileChange[];
  /** The step someone said they are working on now (an AI or a person), when it is still an open step. */
  now?: PlanNow | null;
  /** A workspace moved to its database: every key is the item's id, each item carries its `rev`, and the poll token is `dbId:revision`. */
  store?: 'database';
  revision?: number;
  dbId?: string;
}

export interface IncomingCommit {
  sha: string;
  author: string;
  subject: string;
  at: string;
  firstBodyLine?: string;
  fileCount?: number;
  incoming: true;
  webUrl?: string;
}

export interface IncomingRepo {
  repo: string;
  remote: string | null;
  ref?: string | null;
  remoteRepo?: string | null;
  branch: string | null;
  host: IncomingHost | null;
  lastFetchAt: string | null;
  fetching: boolean;
  state: IncomingState;
  message: string | null;
  behind: number;
  commits: IncomingCommit[];
  more: number;
}

export interface IncomingCommitsReport {
  at: string;
  repos: IncomingRepo[];
}

export interface NewsIncomingRepo {
  repo: string;
  host: IncomingHost | null;
  groups: NewsIncomingGroup[];
}

export interface NewsCommitNote {
  id: string;
  repo: string;
  sha: string;
  shortSha: string;
  title: string;
  body: string;
  by: string;
  at: string;
}

export interface NewsAnswer { path: string; question: string; change: 'added' | 'changed' | 'out-of-date'; copies: number; at: string }

export interface WhatsNew {
  reader: string;
  /** When this report was made; hand it to `markSeen` to say the reader has looked. */
  at: string;
  /** How far back the report reaches. */
  from: string;
  /** `last-look`: since the reader's record. `first-look`: they have none, so the last few days. `time`: a time they asked for. */
  basis: 'last-look' | 'first-look' | 'time';
  /** The plan's changes, oldest first. The ones listed are the newest, so `more` counts older ones. */
  plan: NewsSection<PlanFileChange>;
  /** Newest first. */
  documents: NewsSection<NewsDocument>;
  /** Newest first. */
  knowledge: NewsSection<NewsKnowledge>;
  /** Newest first. */
  notes?: NewsSection<NewsCommitNote>;
  lineNotes?: NewsSection<LineNote>;
  answers?: NewsSection<NewsAnswer>;
  commits: NewsRepo[];
  /** Unseen commits sitting on local remote-tracking refs (never fetched during news). */
  incoming?: NewsIncomingRepo[];
  /** Things that could not be read, one line each. A repository that could not be read is in `commits` instead. */
  problems: string[];
  /** Nothing changed in any section. */
  empty: boolean;
}
