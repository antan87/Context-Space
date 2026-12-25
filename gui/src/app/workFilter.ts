/** Which of the other workspaces the menu shows. The choice is kept for the next visit. */
import type { WorkGroup, WorkState } from './workState.js';

/** `active` is what waits for the person and what works: where there is something to do or to follow. */
export type WorkFilter = 'all' | 'active' | WorkGroup;

const KEY = 'ctxspace_menu_workspaces_v1';
const FILTERS: readonly string[] = ['all', 'active', 'needs', 'working', 'stopped'] satisfies WorkFilter[];

export const passes = (filter: WorkFilter, state: WorkState | undefined) =>
  filter === 'all' || state?.group === filter || (filter === 'active' && (state?.group === 'needs' || state?.group === 'working'));

export function savedWorkFilter(): WorkFilter {
  try {
    const saved = localStorage.getItem(KEY);
    return saved && FILTERS.includes(saved) ? saved as WorkFilter : 'all';
  } catch {
    return 'all';
  }
}

export function saveWorkFilter(filter: WorkFilter) {
  try { localStorage.setItem(KEY, filter); } catch { /* Optional preference. */ }
}
