/**
 * @module shared/screen
 * What the AI shows on the person's screen, what it asks, and what else changed while the screen was open.
 */

export interface InputRequest {
  id: string;
  timestamp: string;
  harness: string;
  message: string;
  /** Short answers the agent suggests. A button fills the prompt with one; the user still presses Enter. */
  options?: string[];
}

export type ScreenReaderView = 'document' | 'file' | 'diff' | 'pull-request';

export type PullRequestTab = 'code' | 'comments' | 'checks';

export type AnnotationTag = 'question' | 'risk' | 'todo';

export type MilestoneProposalKind = 'reopen' | 'complete';

/** What the AI did to a milestone: started, blocked, finished or reopened it. */
export type MilestoneEventState = 'in_progress' | 'blocked' | 'done' | 'reopened';

interface Base { id: string; timestamp: string; harness: string }

export type ScreenEvent = Base & (
  | { event: 'show'; payload: { view: ScreenReaderView; path?: string; repo?: string; line?: number; endLine?: number; note?: string; number?: number; tab?: PullRequestTab; comment?: string } }
  | { event: 'annotate'; payload: { path: string; repo?: string; line: number; endLine?: number; text: string; tag: AnnotationTag } }
  | { event: 'next'; payload: { title: string; reason: string; path?: string; repo?: string; line?: number } }
  | { event: 'milestone'; payload: { stepId: string; state: MilestoneEventState; note?: string } }
  | { event: 'milestone_proposal'; payload: { stepId: string; proposal: MilestoneProposalKind; reason: string } }
  /** The board was changed (by a person or an AI); `revision` is the one it has now. A screen reads the board again. */
  | { event: 'board'; payload: { revision: number; changes: number } }
);

/** Everything the live feed carries to the screen. */
export type LiveEvent =
  | { type: 'screen'; event: ScreenEvent }
  | { type: 'question'; request: InputRequest }
  | { type: 'answered'; timestamp: string }
  /** PLAN.md changed on disk, whoever changed it (an AI's own edit, the CLI, another window): read it again. */
  | { type: 'plan'; timestamp: string }
  /** A commit landed or a branch moved in a repository of this workspace, or a background PR lookup settled: read recent commits again. */
  | { type: 'commits'; timestamp: string }
  /** A document was added, removed or changed in the workspace folder (what the Workspace files list shows): list it again. */
  | { type: 'files'; timestamp: string };
