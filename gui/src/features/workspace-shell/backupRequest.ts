/** Whether the notes of a workspace would survive losing this computer. */
import { useQuery } from '@tanstack/react-query';
import { apiFetch } from '../../lib/api/client.js';
import type { WorkspaceBackupStatus } from '../../types.js';

/**
 * Read-only. The server has no route that adds a remote or pushes, so the notice built on this
 * only shows the commands to run; it cannot run them.
 */
export function useWorkspaceBackup(workspaceId: string) {
  return useQuery({
    queryKey: ['workspace-backup', workspaceId],
    queryFn: ({ signal }) =>
      apiFetch<{ backup: WorkspaceBackupStatus }>(`/api/workspace/${encodeURIComponent(workspaceId)}/backup`, { signal }),
    select: (data) => data.backup,
    staleTime: 60_000,
    retry: false,
  });
}
