import { useCallback } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { apiFetch } from '../../lib/api/client.js';
import { toErrorMessage } from '../../lib/errors.js';
import { createStore, useStore } from '../../lib/smallStore.js';
import type { WorkspaceSyncResult } from '../../types.js';
import { repoChangesKey } from '../../lib/requests/useRepoChanges.js';

interface Sync { running: boolean; results: WorkspaceSyncResult[] | null }

const IDLE: Sync = { running: false, results: null };
const syncs = createStore<Record<string, Sync>>({});

/** Brings a workspace's repositories up to date with their base branch. The outcome stays until it is dismissed. */
export function useSyncWorkspace(workspace: string, showToast?: (message: string, type?: 'success' | 'error' | 'info') => void) {
  const queryClient = useQueryClient();
  const { running, results } = useStore(syncs)[workspace] ?? IDLE;

  const sync = useCallback(async () => {
    syncs.patch({ [workspace]: { running: true, results: null } });
    let found: WorkspaceSyncResult[] | null = null;
    try {
      const data = await apiFetch<{ results?: WorkspaceSyncResult[] }>(`/api/workspace/${encodeURIComponent(workspace)}/sync`, { method: 'POST' });
      found = data.results ?? [];
      void queryClient.invalidateQueries({ queryKey: repoChangesKey(workspace) });
    } catch (error) {
      showToast?.(`Could not sync: ${toErrorMessage(error, 'the server did not answer.')}`, 'error');
    } finally {
      syncs.patch({ [workspace]: { running: false, results: found } });
    }
  }, [queryClient, workspace, showToast]);

  const dismiss = useCallback(() => syncs.patch({ [workspace]: IDLE }), [workspace]);
  return { syncing: running, syncResults: results, sync, dismissSync: dismiss };
}
