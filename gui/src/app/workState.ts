/**
 * What goes on in a workspace that is not open, in one word and since when: the menu shows it so a person sees where to
 * look first. Pure, so the rules can be tested without a page.
 */
import { asksToShip } from '../../../src/agent/asks-to-ship.js';
import { CI, conversationStatus, SHIP, type ConversationState } from './useConversationMenuState.js';
import type { WaitsFor } from './waitingWork.js';
import type { WorkSummary } from '../../../src/agent/conversation-summary.js';
import type { GoalReached } from '../../../src/shared/plan.js';
import type { RunningTerminal } from '../lib/requests/terminals.js';
import { workingIn } from '../components/sessions/liveSessions.js';

export type WorkGroup = 'needs' | 'working' | 'done' | 'stopped';
export interface WorkState {
  group: WorkGroup;
  icon: ConversationState | 'Goal reached' | 'Stopped';
  /** Since when it waits or is still (ms). Not said of one that works. */
  since?: number;
  /** The question that waits for the person. */
  asks?: string;
  /** What an AI says it reached. */
  reached?: string;
  /** When this workspace last had real AI messages or AI work (ms). */
  lastWorkAt?: number;
}

/** When a running terminal last did real work; idle starts without a submitted prompt return 0. */
export function terminalWorkAt(terminal: RunningTerminal): number {
  if (terminal.idleStart) return 0;
  return Date.parse(terminal.lastWorkAt ?? terminal.lastOutputAt ?? '') || 0;
}

/** What waits for the person comes first, then what runs, then a goal that is reached. "Stopped" is an AI that worked here and does not now. */
export function workState(work: WorkSummary | null | undefined, terminals: readonly RunningTerminal[], waits: WaitsFor | undefined, now: number, goal?: GoalReached): WorkState | undefined {
  const { status, waiting } = conversationStatus(work, false);
  const last = Math.max(work?.workedAt ?? 0, work?.lastAt ?? 0, work?.cliAt ?? 0, ...terminals.map(terminalWorkAt));
  if (waiting || waits) {
    // A command or a sign-in stops the agent now, so it goes before a question.
    const question = !waiting || status === 'Question' || status === SHIP;
    const asks = !question ? undefined : status === SHIP ? work?.asks : waits?.asks ?? work?.asks;
    const icon = !question ? status! : asksToShip(asks) ? SHIP : 'Question';
    const since = waits?.since || work?.lastAt || work?.workedAt;
    // A question without a date is no sign of work today.
    return { group: 'needs', icon, since, ...(asks ? { asks } : {}), lastWorkAt: Math.max(waits?.since ?? 0, last) };
  }
  const workspace = terminals[0]?.workspace;
  const terminalWorks = workspace !== undefined && workingIn(terminals, workspace, now);
  if (status === 'Running' || status === CI || terminalWorks) {
    return { group: 'working', icon: status === CI && !terminalWorks ? CI : 'Running', lastWorkAt: Math.max(now, last) };
  }
  const reachedAt = goal && Date.parse(goal.at);
  // A message after the report means that the work goes on.
  if (goal && reachedAt && reachedAt >= (work?.saidAt ?? 0)) {
    return { group: 'done', icon: 'Goal reached', reached: goal.summary, since: reachedAt, lastWorkAt: Math.max(reachedAt, last) };
  }
  return last ? { group: 'stopped', icon: 'Stopped', since: last, lastWorkAt: last } : undefined;
}

const STEPS = [[60, 'min', 'minute'], [24, 'h', 'hour'], [7, 'd', 'day'], [Infinity, 'w', 'week']] as const;

/** How long ago, for the end of a row ("5 min", "3 h", "2 d") and in full for a tooltip ("3 hours ago"). */
export function ago(since: number, now: number): { short: string; long: string } {
  let count = Math.floor(Math.max(0, now - since) / 60_000);
  if (count < 1) return { short: 'now', long: 'just now' };
  for (const [size, short, long] of STEPS) {
    if (count < size) return { short: `${count} ${short}`, long: `${count} ${long}${count === 1 ? '' : 's'} ago` };
    count = Math.floor(count / size);
  }
  return { short: '', long: '' };
}
