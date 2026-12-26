import { afterEach, expect, it, vi } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { flushSync } from 'react-dom';
import type { WorkspaceStatus } from '../types.js';

interface StatusPage {
  statuses: Record<string, WorkspaceStatus>;
  total: number;
  nextOffset: number | null;
}

const invalidateQueries = vi.fn();
let currentData: { pages: StatusPage[] } = {
  pages: [
    {
      statuses: {
        alpha: {
          id: 'alpha',
          branchName: 'alpha',
          changedFiles: 1,
          dirtyRepos: 1,
          runningServices: 0,
          syncStatus: 'up-to-date',
          pendingValidation: false,
          activeAssistants: [],
        },
      },
      total: 2,
      nextOffset: 1,
    },
  ],
};

vi.mock('@tanstack/react-query', () => ({
  useQueryClient: () => ({ invalidateQueries }),
}));
vi.mock('../lib/api/workspaces.js', () => ({
  useWorkspaces: () => ({ data: [], isLoading: false }),
  useWorkspacesStatus: () => ({
    data: currentData,
    isLoading: false,
    hasNextPage: false,
    isFetching: false,
    isError: false,
    fetchNextPage: vi.fn(),
    refetch: vi.fn(),
  }),
}));

import { useWorkspaceList } from './useWorkspaceList.js';

let root: Root | undefined;

afterEach(() => {
  root?.unmount();
  root = undefined;
});

it('keeps the same workspaceStatuses object across unrelated renders and updates when pages change', () => {
  const seen: Array<Record<string, WorkspaceStatus>> = [];

  function Host({ tick }: { tick: number }) {
    const { workspaceStatuses } = useWorkspaceList({ ready: true, statusShown: true });
    seen.push(workspaceStatuses);
    return <span data-tick={tick}>{Object.keys(workspaceStatuses).join(',')}</span>;
  }

  document.body.innerHTML = '<div id="root"></div>';
  root = createRoot(document.querySelector('#root')!);

  flushSync(() => root!.render(<Host tick={1} />));
  flushSync(() => root!.render(<Host tick={2} />));

  expect(seen).toHaveLength(2);
  expect(Object.is(seen[0], seen[1])).toBe(true);

  currentData = {
    pages: [
      ...currentData.pages,
      {
        statuses: {
          beta: {
            id: 'beta',
            branchName: 'beta',
            changedFiles: 0,
            dirtyRepos: 0,
            runningServices: 1,
            syncStatus: 'up-to-date',
            pendingValidation: false,
            activeAssistants: [],
          },
        },
        total: 2,
        nextOffset: null,
      },
    ],
  };

  flushSync(() => root!.render(<Host tick={3} />));
  expect(seen).toHaveLength(3);
  expect(Object.is(seen[1], seen[2])).toBe(false);
  expect(Object.keys(seen[2]!).sort()).toEqual(['alpha', 'beta']);
});
