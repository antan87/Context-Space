import { useCallback, useEffect, useMemo } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useWorkspaces, useWorkspacesStatus } from '../lib/api/workspaces.js';
import type { Feature, WorkspaceStatus } from '../types.js';

/** A stable empty list, so a hook that depends on the workspaces does not run again on every render while they load. */
const NO_WORKSPACES: Feature[] = [];

/**
 * Every workspace and how each one stands. The state of a workspace is expensive for the server, so it is read in
 * pages, and only while a screen shows it (`statusShown`); `ready` holds it back until the settings are there.
 */
export function useWorkspaceList({ ready, statusShown }: { ready: boolean; statusShown: boolean }) {
  const queryClient = useQueryClient();
  const workspacesQuery = useWorkspaces();
  const statusesQuery = useWorkspacesStatus({
    enabled: ready && statusShown,
    intervalMs: statusShown && (workspacesQuery.data?.length ?? 0) <= 24 ? 15_000 : false,
  });
  const { hasNextPage, isFetching: isFetchingStatuses, isError: statusesError, fetchNextPage } = statusesQuery;
  useEffect(() => {
    if (statusShown && hasNextPage && !isFetchingStatuses && !statusesError) {
      void fetchNextPage();
    }
  }, [statusShown, hasNextPage, isFetchingStatuses, statusesError, fetchNextPage]);

  const workspaces = workspacesQuery.data ?? NO_WORKSPACES;
  // Archived workspaces are records: pages that start work only offer active ones.
  const activeWorkspaces = useMemo(() => workspaces.filter((workspace) => !workspace.archivedAt), [workspaces]);
  const workspaceStatuses: Record<string, WorkspaceStatus> = useMemo(
    () => Object.assign({}, ...(statusesQuery.data?.pages.map((page) => page.statuses) ?? [])),
    [statusesQuery.data],
  );
  const lastStatusPage = statusesQuery.data?.pages.at(-1);

  const refresh = useCallback(async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['workspaces'] }),
      queryClient.invalidateQueries({ queryKey: ['workspaces-status'] }),
    ]);
  }, [queryClient]);

  return {
    workspaces,
    activeWorkspaces,
    workspacesLoading: workspacesQuery.isLoading,
    workspaceStatuses,
    checkedWorkspaceCount: lastStatusPage?.nextOffset ?? lastStatusPage?.total ?? 0,
    statusesComplete: !statusesQuery.isLoading && !statusesQuery.hasNextPage && !statusesQuery.isError,
    statusesError: statusesQuery.isError,
    retryStatuses: () => { void statusesQuery.refetch(); },
    refresh,
  };
}
