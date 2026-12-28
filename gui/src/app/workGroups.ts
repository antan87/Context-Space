/**
 * Groups workspaces in the left menu by real AI work (messages or AI activity), never by opening/visit order.
 * Uses local calendar day boundaries so grouping matches the user's own day across midnight and DST changes.
 */
import type { WorkState } from './workState.js';

export type WorkTimeGroup = 'today' | 'week' | 'other';

export interface GroupedWorkspace<T> {
  entry: T;
  title: string;
  state: WorkState | undefined;
}

export function localDayStart(ms: number): number {
  const date = new Date(ms);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

export function previousSixDaysStart(ms: number): number {
  const date = new Date(ms);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() - 6).getTime();
}

function workTimestamp(state: WorkState | undefined): number {
  return state?.lastWorkAt ?? state?.since ?? 0;
}

export function workTimeGroup(state: WorkState | undefined, now: number): WorkTimeGroup {
  if (!state) return 'other';
  if (state.group === 'working') return 'today';
  const at = workTimestamp(state);
  if (at >= localDayStart(now)) return 'today';
  if (at >= previousSixDaysStart(now)) return 'week';
  return 'other';
}

function compareByTitleAndBranch<T extends { branchName: string }>(a: GroupedWorkspace<T>, b: GroupedWorkspace<T>): number {
  return a.title.localeCompare(b.title) || a.entry.branchName.localeCompare(b.entry.branchName);
}

export function groupWorkspaces<T extends { branchName: string; createdAt: string }>(
  items: readonly GroupedWorkspace<T>[],
  now: number,
): Record<WorkTimeGroup, GroupedWorkspace<T>[]> {
  const today: GroupedWorkspace<T>[] = [];
  const week: GroupedWorkspace<T>[] = [];
  const other: GroupedWorkspace<T>[] = [];
  for (const item of items) {
    const group = workTimeGroup(item.state, now);
    if (group === 'today') today.push(item);
    else if (group === 'week') week.push(item);
    else other.push(item);
  }
  const byWorkDesc = (a: GroupedWorkspace<T>, b: GroupedWorkspace<T>) =>
    workTimestamp(b.state) - workTimestamp(a.state) || compareByTitleAndBranch(a, b);
  today.sort(byWorkDesc);
  week.sort(byWorkDesc);
  other.sort((a, b) => {
    const aWork = workTimestamp(a.state);
    const bWork = workTimestamp(b.state);
    if (aWork > 0 && bWork > 0) return bWork - aWork || compareByTitleAndBranch(a, b);
    if (aWork > 0) return -1;
    if (bWork > 0) return 1;
    return (Date.parse(b.entry.createdAt) || 0) - (Date.parse(a.entry.createdAt) || 0) || compareByTitleAndBranch(a, b);
  });
  return { today, week, other };
}
