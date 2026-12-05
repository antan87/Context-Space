/**
 * What each open chat says about itself: what it is working on, and whether it needs the developer. Pure, so the
 * rules can be tested without a DOM. The words are the developer's own (the assignment's objective, the workspace
 * description) or the plan's milestone title; the state comes from the same facts as the Where Are We strip, so a
 * tab and the strip never disagree.
 */

import type { ProgressFacts, WorkGuidance } from '../../types.js';
import { goalLine, stripState, type StripTone } from '../progress/progressView.js';

const GOAL_LIMIT = 160;

export interface ThreadSummary {
  branch: string;
  /** What the chat is working on. Empty when nothing says. */
  goal: string;
  /** The source text behind the shortened goal, for a tooltip. */
  fullGoal: string;
  tone: StripTone;
  /** The state in words. Empty while the facts are still loading. */
  label: string;
  /** Every milestone is done and nothing needs the developer: time to review and finish. */
  finished: boolean;
  /** What the AI asked and is waiting for, on one line. Empty when it is not waiting. */
  question: string;
}

export interface ThreadInput {
  branch: string;
  facts?: ProgressFacts;
  guidance?: WorkGuidance;
  /** The workspace's own description, used when neither the assignment nor the plan names a goal. */
  description?: string;
  /** The AI has asked the developer something and is waiting in this chat. */
  waiting: boolean;
  /** What it asked. */
  question?: string;
}

const oneLine = (text: string) => {
  const line = text.split(/\r?\n/).map((part) => part.trim()).find(Boolean) ?? '';
  return line.length <= GOAL_LIMIT ? line : `${line.slice(0, GOAL_LIMIT - 3).trimEnd()}...`;
};

export function threadSummary({ branch, facts, guidance, description, waiting, question }: ThreadInput): ThreadSummary {
  const source = goalLine(guidance, facts);
  const headline = oneLine(source.text);
  const goal = headline || oneLine(description ?? '');
  const fullGoal = headline ? (source.full ?? source.text).trim() : description?.trim() ?? '';
  if (waiting) return { branch, goal, fullGoal, tone: 'needs', label: 'Waiting for you', finished: false, question: oneLine(question ?? '') };
  if (!facts) return { branch, goal, fullGoal, tone: 'idle', label: '', finished: false, question: '' };
  const state = stripState(facts);
  return { branch, goal, fullGoal, tone: state.tone, label: state.label, finished: state.tone === 'done', question: '' };
}

/**
 * Whether the open chats' progress should be read from the server. Only the sidebar shows it, so it is read while the
 * full sidebar is showing and the window is being looked at; the rail shows no summaries, and a window nobody is
 * looking at needs none.
 */
export function shouldReadThreads({ sidebarExpanded, windowAttentive }: { sidebarExpanded: boolean; windowAttentive: boolean }): boolean {
  return sidebarExpanded && windowAttentive;
}
