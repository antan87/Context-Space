import { useMutation, useQueryClient } from '@tanstack/react-query';
import { apiFetch, ApiError } from '../../lib/api/client.js';
import { repoChangesKey } from '../../lib/requests/useRepoChanges.js';
import { savedSessionsKey } from '../../lib/requests/savedSessionsKey.js';

type ShowToast = (message: string, type?: 'success' | 'error' | 'info') => void;

/** Adds a repository to a workspace and refreshes everything that lists its repositories. */
export function useAddRepo(showToast: ShowToast | undefined) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ workspace, repoPath }: { workspace: string; repoPath: string }) =>
      apiFetch<{ success: boolean }>(`/api/workspace/${encodeURIComponent(workspace)}/repo`, {
        method: 'POST',
        body: JSON.stringify({ repoPath }),
      }),
    onSuccess: async (_data, { workspace }) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['workspaces'] }),
        queryClient.invalidateQueries({ queryKey: ['workspaces-status'] }),
      ]);
      void queryClient.invalidateQueries({ queryKey: ['workspace-services', workspace] });
      void queryClient.invalidateQueries({ queryKey: repoChangesKey(workspace) });
      void queryClient.invalidateQueries({ queryKey: savedSessionsKey(workspace) });
      showToast?.('Repository successfully added and configurations updated.', 'success');
    },
    onError: (error) => showToast?.(error instanceof ApiError
      ? `Failed to add repository: ${error.message}`
      : 'Network error while adding repository.', 'error'),
  });
}
