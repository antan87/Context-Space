/** The repositories of a workspace and what may be done with their changes. */
import { type QueryClient, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiFetch } from '../../lib/api/client.js';
import type { FinishRecord, ProgressionDecision, WorkspaceRepository } from '../../types.js';
import { workingIn } from '../../components/sessions/liveSessions.js';
import { RUNNING_TERMINALS_KEY } from '../../lib/requests/useRunningTerminals.js';
import { newsKey, recentCommitsKey } from '../plan/whatsNew.js';
import type { RunningTerminal } from '../../lib/requests/terminals.js';

/**
 * Live per-repo state: edit boundary, branch, HEAD and changed files. Re-read every 30 seconds while the
 * window is visible (TanStack pauses it in a hidden tab), so a folder switched to another branch from a
 * terminal or an editor is flagged soon after, not only when the window next gets focus.
 */
export const WORKSPACE_REPOSITORIES_POLL_MS = 30_000;

/** While no AI works in the workspace, branches and changes rarely move; each read runs several git processes per repository. */
export const WORKSPACE_REPOSITORIES_IDLE_POLL_MS = 120_000;

export function useWorkspaceRepositories(wsId: string | null) {
  const queryClient = useQueryClient();
  return useQuery({
    queryKey: ['workspace-repositories', wsId],
    queryFn: async ({ signal }) => (await apiFetch<{ repositories: WorkspaceRepository[] }>(
      `/api/workspace/${encodeURIComponent(wsId!)}/repositories`, { signal },
    )).repositories,
    enabled: Boolean(wsId),
    refetchInterval: () => (workingIn(queryClient.getQueryData<RunningTerminal[]>(RUNNING_TERMINALS_KEY), wsId ?? '', Date.now())
      ? WORKSPACE_REPOSITORIES_POLL_MS : WORKSPACE_REPOSITORIES_IDLE_POLL_MS),
  });
}

/** The shared finish policy decision for the current content. */
export function useProgression(wsId: string | null) {
  return useQuery({
    queryKey: ['workspace-progression', wsId],
    queryFn: ({ signal }) => apiFetch<ProgressionDecision>(`/api/workspace/${encodeURIComponent(wsId!)}/progression`, { signal }),
    enabled: Boolean(wsId),
  });
}

/** The durable record of the latest finish run, to resume after a restart. */
export function useLastFinish(wsId: string | null) {
  return useQuery({
    queryKey: ['workspace-finish-last', wsId],
    queryFn: async ({ signal }) => (await apiFetch<{ lastFinish: FinishRecord | null }>(
      `/api/workspace/${encodeURIComponent(wsId!)}/finish/last`, { signal },
    )).lastFinish,
    enabled: Boolean(wsId),
  });
}

/**
 * Invalidates every view derived from a workspace's repositories, verification
 * or delivery, so one mutation updates all visible surfaces together.
 */
export function invalidateDeliveryState(queryClient: QueryClient, wsId: string): Promise<unknown> {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: newsKey(wsId) }),
    queryClient.invalidateQueries({ queryKey: recentCommitsKey(wsId) }),
    // A commit's own header (pushed or not, the forge link) changes when it is pushed; the open commit, file and scroll stay as they are.
    queryClient.invalidateQueries({ queryKey: ['board-commit', wsId] }),
    queryClient.invalidateQueries({ queryKey: ['workspace-repositories', wsId] }),
    queryClient.invalidateQueries({ queryKey: ['workspace-progression', wsId] }),
    queryClient.invalidateQueries({ queryKey: ['workspace-finish-last', wsId] }),
    queryClient.invalidateQueries({ queryKey: ['workspace-lifecycle', wsId] }),
    queryClient.invalidateQueries({ queryKey: ['workspaces-status'] }),
    queryClient.invalidateQueries({ queryKey: ['workspaces'] }),
  ]);
}
