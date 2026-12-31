/**
 * Areas: the logical grouping of the board at Level 0 ("Board") and Level 1 (inside an Area).
 *
 * Level 0 presents work grouped into Areas — one area per checkpoint, `plan:own` for loose steps
 * and waiting decisions outside checkpoints, or a fallback `area:work` ('Current work') when there
 * is workspace content but no plan checkpoints.
 *
 * Each area partitions its related steps, waiting decisions, source documents, commits, and cards (`build.ts`).
 * Level 0 and Level 1 are both fitted to the screen without scrolling or panning, and nothing is shrunk below a readable
 * size: Level 0 is cards when they fit at that size, and one-line rows when they do not (`../overview/plan.ts`).
 */

import type { RepoChangeSummary } from '../../../lib/content/changeSummary.js';
import type { Node } from '@xyflow/react';
import type { WorkDocument } from '../../../types.js';
import type { Focus } from '../../plan/focus.js';
import type { PlanFileDecision, PlanFileStep, PlanProof } from '../../plan/planFile.js';
import type { NewsCommit } from '../../plan/whatsNew.js';
import type { BoardCard } from '../boardData.js';
import type { GroupedWorkspaceFile, GroupedWorkspaceFiles } from '../workspaceFilesArea.js';
import type { AnswerCounts, AnswerView } from '../questionsArea.js';
import type { AreaCountItem } from '../boardCountNav.js';
import type { LaneCard } from '../boardLayout.js';

export type AreaPicture = {
  path: string;
  alt: string;
  title?: string;
  card?: string;
  stepKey?: string;
  text?: string;
  byline?: string;
};
export type AreaOpenStep = { key: string; text: string; done: boolean };

export type AreaData = {
  kind: 'checkpoint' | 'plan' | 'work' | 'files' | 'questions';
  title: string;
  done: boolean;
  /** The focus Area: the one the work is on (the step someone said they work on, where work last happened, else the plan's first open checkpoint). It is Now only when `nowSet`. */
  current: boolean;
  /** Someone said which step is being worked on and it is in this Area: only then is it called Now. A guess from recent work or the plan's order is never Now. */
  nowSet: boolean;
  /** How the focus Area was chosen (`set` -> "Now", `recent` -> "Last worked on", `plan` -> "Next up"). */
  focusSource?: Focus['source'];
  /** The key of the focus step, in the focus Area. */
  focusStep?: string;
  /** Up to 3 open workable steps (skipping headings) for the focus Area in Tier 1. */
  openSteps?: AreaOpenStep[];
  /** The next open step text that is not a heading (for Tier 4). */
  nextOpenStep?: string;
  /** The first waiting question's text for Tier 2. */
  waitingQuestion?: string;
  /** Summary of news items for this area (e.g. "2 commits, 1 picture") for Tier 3. */
  newsSummary?: string;
  /** Timestamp of the newest fresh change in this area. */
  newestChangeTime?: number;
  /** Flags deciding what the hero card draws whole so nothing is ever cut mid-line. */
  heroShowPreview?: boolean;
  heroShowPictures?: boolean;
  heroShowFooter?: boolean;
  heroOpenStepLimit?: number;
  /** The tier of this Area in the overview (1..5). */
  tier?: 1 | 2 | 3 | 4 | 5;
  stepsDone: number;
  stepsTotal: number;
  waitingCount: number;
  noteCount: number;
  fileCount: number;
  pictureCount: number;
  pageCount?: number;
  artifactSummary?: {
    total: number;
    ai: number;
    aiTitles?: string[];
    rows: Array<{
      path: string;
      title: string;
      picture: boolean;
      repo?: { name: string; path: string };
      label?: string;
      age: string;
      author?: string;
      updatedBy?: string;
      edited?: string;
    }>;
  };
  /** What an answer holds, for the Area of a question. */
  answerCounts?: AnswerCounts;
  documentCount: number;
  commitCount: number;
  archivedCount: number;
  /** Up to 3 image file paths from visible picture file cards in this area, for miniature previews. */
  pictures: AreaPicture[];
  /** A short line shown when there are no pictures: e.g. the first waiting question, newest commit subject, or first note title. */
  preview?: string;
  /** Warning when a repository in this area had a read problem. */
  warning?: string;
  /** True when any visible card in this area was made/updated in the last minute by an AI (`isFresh`). */
  fresh: boolean;
  freshKey?: string;
  /** The key of the step that changed, when there are fresh plan changes. */
  freshStepKey?: string;
  /** The key of the decision that changed, when there are fresh decision updates. */
  freshDecisionKey?: string;
  /** The key of the checkpoint that changed, when there are fresh checkpoint updates. */
  freshCheckpointKey?: string;
  /** Number of fresh updates in this area. */
  updateCount?: number;
  /** Items of fresh updates and changes for Tier 3, each an interactive count. */
  newsItems?: AreaCountItem[];
  /** "1 question": the answers placed beside this Area, as a count of its own; its button opens `questionTarget`, the newest. */
  questionItem?: AreaCountItem;
  questionTarget?: string;
  /** For an answer placed beside an Area: the Area it is about, which its header names and steps into. */
  about?: { id: string; title: string };
};

export type AreaNode = Node<AreaData, 'area'>;
/** The same Area as one line of the overview. */
export type AreaRowNode = Node<AreaData, 'areaRow'>;
export type AreaFoldData = {
  /** How many Areas it holds: the finished ones (`done`), or the finished ones and others that did not fit (`more`). */
  count: number;
  kind: 'done' | 'more';
  /** How many Areas holding a question did not fit, when questions are folded. */
  waitingCount?: number;
  /** How many open Areas did not fit, when both open and finished ones are folded. */
  moreCount?: number;
  /** How many finished Areas are folded, when both open and finished ones are folded. */
  doneCount?: number;
  /** Whether they are shown: the row is then the one that folds them again. */
  expanded: boolean;
  /** What a press on the row does. The layout leaves it out: the board puts it in. */
  onToggle?: () => void;
  /** When the done cards include the Plan card, only checkpoints count toward checkpoint progress. */
  doneCheckpointCount?: number;
  planDone?: boolean;
};

/** The one last row of the overview that holds the Areas that did not fit. */
export type AreaFoldNode = Node<AreaFoldData, 'areaFold'>;
/** The same Area as a small card of the overview. */
export type AreaMiniNode = Node<AreaData, 'areaMini'>;
export type OverviewNode = AreaNode | AreaRowNode | AreaMiniNode | AreaFoldNode;

export interface BoardAreaRepo {
  repo: { repo: string; commits: NewsCommit[]; more: number; moreAtLeast?: boolean; problem?: string };
  commits: NewsCommit[];
  laneId: string;
  cards: LaneCard[];
}

export interface BoardArea {
  /** The work not committed yet, per repository, with the files it touches. Added by the Board from the change listing; only the current Area draws it. */
  uncommitted?: RepoChangeSummary[];
  id: string;
  kind: 'checkpoint' | 'plan' | 'work' | 'files' | 'questions';
  checkpointKey?: string;
  check?: string | null;
  proof?: PlanProof;
  /** A checkpoint's own lines (why it exists) and its outcome, as the plan has them. */
  detail?: string;
  outcome?: string;
  data: AreaData;
  planItems?: { steps: PlanFileStep[]; decisions: PlanFileDecision[]; waitingKeys?: string[]; check?: string | null; proof?: PlanProof };
  documents: WorkDocument[];
  repos: BoardAreaRepo[];
  cards: BoardCard[];
  archivedCount: number;
  allMemberNodeIds: string[];
  workspaceFiles?: GroupedWorkspaceFiles;
  /** The answer an Area of a question shows, as rows of cards. */
  answer?: AnswerView;
  stepFiles?: Record<string, GroupedWorkspaceFile[]>;
}

export type Size = { width: number; height: number };
export type Viewport = { x: number; y: number; zoom: number };
