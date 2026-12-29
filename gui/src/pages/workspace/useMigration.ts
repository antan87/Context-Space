import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { BRAND_NAME } from '../../lib/brand.js';
import { legacyWorkspaceKey, useIsLegacyWorkspace } from '../../lib/api/workspaces.js';
import { API_BASE } from '../../lib/apiBase.js';
import { toErrorMessage } from '../../lib/errors.js';
import type { ShowToast } from './types.js';

/** Whether the workspace still has the format of an earlier version, and the way to upgrade it. */
export function useMigration(workspaceId: string, onMigrated: (() => void) | undefined, showToast: ShowToast | undefined) {
  const needed = useIsLegacyWorkspace(workspaceId).data ?? false;
  const queryClient = useQueryClient();
  const [running, setRunning] = useState(false);
  return {
    needed, running,
    async run() {
      if (running) return;
      setRunning(true);
      try {
        const response = await fetch(`${API_BASE}/api/workspace/${encodeURIComponent(workspaceId)}/migrate`, { method: 'POST' });
        if (!response.ok) throw new Error('Migration failed');
        showToast?.(`Workspace successfully upgraded to native ${BRAND_NAME}!`, 'success');
        queryClient.setQueryData(legacyWorkspaceKey(workspaceId), false);
        onMigrated?.();
      } catch (e) {
        showToast?.(toErrorMessage(e, 'Failed to migrate workspace'), 'error');
      } finally {
        setRunning(false);
      }
    },
  };
}

export type Migration = ReturnType<typeof useMigration>;
