import { describe, expect, it } from 'vitest';
import { groupWorkspaces, localDayStart, previousSixDaysStart, workTimeGroup } from './workGroups.js';
import type { WorkState } from './workState.js';

const NOW = new Date(2026, 11, 28, 12, 0, 0).getTime();
const TODAY_START = localDayStart(NOW);
const WEEK_START = previousSixDaysStart(NOW);

const item = (branchName: string, title: string, state: WorkState | undefined, createdAt = '2026-10-01T00:00:00Z') => ({
  entry: { branchName, createdAt },
  title,
  state,
});

describe('workGroups', () => {
  it('places workspaces into today, previous 6 days, and other by local calendar boundaries', () => {
    expect(workTimeGroup(undefined, NOW)).toBe('other');
    expect(workTimeGroup({ group: 'needs', icon: 'Question', lastWorkAt: 0 }, NOW)).toBe('other');
    expect(workTimeGroup({ group: 'working', icon: 'Running', lastWorkAt: WEEK_START - 10_000 }, NOW)).toBe('today');
    expect(workTimeGroup({ group: 'stopped', icon: 'Stopped', lastWorkAt: TODAY_START }, NOW)).toBe('today');
    expect(workTimeGroup({ group: 'stopped', icon: 'Stopped', lastWorkAt: TODAY_START - 1 }, NOW)).toBe('week');
    expect(workTimeGroup({ group: 'stopped', icon: 'Stopped', lastWorkAt: WEEK_START }, NOW)).toBe('week');
    expect(workTimeGroup({ group: 'stopped', icon: 'Stopped', lastWorkAt: WEEK_START - 1 }, NOW)).toBe('other');
  });

  it('orders each group by AI work (never visit order), with unworked after older work sorted by createdAt', () => {
    const grouped = groupWorkspaces([
      item('never-old', 'Never old', undefined, '2026-09-01T00:00:00Z'),
      item('never-new', 'Never new', undefined, '2026-11-01T00:00:00Z'),
      item('old-10d', 'Old 10d', { group: 'stopped', icon: 'Stopped', lastWorkAt: WEEK_START - 3 * 86_400_000 }),
      item('old-8d', 'Old 8d', { group: 'stopped', icon: 'Stopped', lastWorkAt: WEEK_START - 86_400_000 }),
      item('week-b', 'Beta week', { group: 'stopped', icon: 'Stopped', lastWorkAt: TODAY_START - 2 * 86_400_000 }),
      item('week-a', 'Alpha week', { group: 'stopped', icon: 'Stopped', lastWorkAt: TODAY_START - 2 * 86_400_000 }),
      item('today-early', 'Early today', { group: 'stopped', icon: 'Stopped', lastWorkAt: TODAY_START + 1000 }),
      item('today-late', 'Late today', { group: 'needs', icon: 'Question', lastWorkAt: TODAY_START + 60_000 }),
      item('running', 'Running', { group: 'working', icon: 'Running', lastWorkAt: NOW }),
    ], NOW);

    expect(grouped.today.map((x) => x.entry.branchName)).toEqual(['running', 'today-late', 'today-early']);
    expect(grouped.week.map((x) => x.entry.branchName)).toEqual(['week-a', 'week-b']);
    expect(grouped.other.map((x) => x.entry.branchName)).toEqual(['old-8d', 'old-10d', 'never-new', 'never-old']);
  });
});
