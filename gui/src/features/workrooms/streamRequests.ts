/** The messages of a workroom. */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiFetch } from '../../lib/api/client.js';
import type { WorkspaceStreamMessage, WorkspaceStreamResponse } from '../../types.js';

export function useWorkspaceStream(workspaceId: string | null, options: { refetchInterval?: number } = {}) {
  return useQuery({
    queryKey: ['workspace-stream', workspaceId],
    queryFn: ({ signal }) => apiFetch<WorkspaceStreamResponse>(`/api/workspace/${encodeURIComponent(workspaceId!)}/stream`, { signal }),
    enabled: Boolean(workspaceId),
    refetchInterval: options.refetchInterval ?? 3000,
  });
}

export function usePostWorkspaceStream(workspaceId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: {
      message: string;
      harness?: string;
      author?: string;
      status?: string;
      stepId?: string;
      evidence?: string;
    }) =>
      apiFetch<{ success: boolean; entry: WorkspaceStreamMessage }>(
        `/api/workspace/${encodeURIComponent(workspaceId)}/stream`,
        {
          method: 'POST',
          body: JSON.stringify(body),
        }
      ),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['workspace-stream', workspaceId] });
    },
  });
}
