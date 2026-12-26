/**
 * What goes on in a workspace that is not open, in one word and since when: the menu shows it so a person sees where to
 * look first. Pure, so the rules can be tested without a page.
 */
import { conversationStatus, type ConversationState } from './useConversationMenuState.js';
import type { WorkSummary } from '../../../src/agent/conversation-summary.js';
import type { RunningTerminal } from '../features/terminal/client.js';
import { workingIn } from '../features/chat/liveSessions.js';

export type WorkGroup = 'needs' | 'working' | 'stopped';
export interface WorkState {
  group: WorkGroup;
  icon: ConversationState | 'Stopped';
  /** Since when it waits or is still (ms). Not said of one that works. */
  since?: number;
}

/** What waits for the person comes first, then what runs. "Stopped" is an AI that worked here and does not now. */
export function workState(work: WorkSummary | null | undefined, terminals: readonly RunningTerminal[], waitsSince: number | undefined, now: number): WorkState | undefined {
  const { status, waiting } = conversationStatus(work, false);
  if (waiting || waitsSince !== undefined) return { group: 'needs', icon: waiting ? status! : 'Question', since: waitsSince || work?.lastAt };
  const workspace = terminals[0]?.workspace;
  if (status === 'Running' || (workspace !== undefined && workingIn(terminals, workspace, now))) return { group: 'working', icon: 'Running' };
  const last = Math.max(work?.lastAt ?? 0, work?.cliAt ?? 0, ...terminals.map((terminal) => Date.parse(terminal.lastOutputAt ?? '') || 0));
  return last ? { group: 'stopped', icon: 'Stopped', since: last } : undefined;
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
