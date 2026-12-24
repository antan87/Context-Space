/** Where a workspace can be opened, and the sessions to go on with. */
import { useQuery } from '@tanstack/react-query';
import { apiFetch } from '../../lib/api/client.js';
import type { AISession, WorkspaceLaunchTarget } from '../../types.js';

export function useWorkspaceLaunchTargets() {
  return useQuery({
    queryKey: ['workspace-launch-targets'],
    queryFn: ({ signal }) => apiFetch<WorkspaceLaunchTarget[]>('/api/workspace-launch-targets', { signal }),
    staleTime: 60_000,
  });
}

export function useWorkspaceRecentSessions(workspaceId: string, enabled: boolean) {
  return useQuery({
    queryKey: ['workspace-recent-sessions', workspaceId],
    queryFn: async ({ signal }) => {
      const params = new URLSearchParams({ limit: '3', desktopHandoffOnly: 'true' });
      const data = await apiFetch<{ sessions: AISession[] }>(
        `/api/workspace/${encodeURIComponent(workspaceId)}/sessions?${params}`, { signal },
      );
      return data.sessions;
    },
    enabled,
    staleTime: 30_000,
  });
}
