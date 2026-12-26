import { useEffect } from 'react';
import { API_BASE } from '../../lib/apiBase.js';
import { createStore, useStore } from '../../lib/smallStore.js';
import type { ToolStatus } from '../../types.js';

type ShowToast = (message: string, type?: 'success' | 'error' | 'info') => void;

export interface PendingToolUpdate {
  toolId: string;
  status: 'downloading' | 'waiting-for-idle' | 'installing' | 'completed' | 'failed';
  message: string;
  output?: string;
  error?: string;
  prefetched?: boolean;
  assetName?: string;
  updatedAt: number;
}

/** An update runs on when Settings is left, and its button still says so on return. */
const tools = createStore<{
  toolsStatus: ToolStatus[];
  toolsLoading: boolean;
  updatingToolId: string | null;
  pendingJobs: Record<string, PendingToolUpdate>;
}>({
  toolsStatus: [], toolsLoading: false, updatingToolId: null, pendingJobs: {},
});

const ACTIVE_STATUSES = new Set<PendingToolUpdate['status']>(['downloading', 'waiting-for-idle', 'installing']);

async function checkTools(force = false) {
  tools.patch({ toolsLoading: true });
  try {
    const res = await fetch(`${API_BASE}/api/updates/tools${force ? '?force=true' : ''}`);
    if (res.ok) tools.patch({ toolsStatus: await res.json() });
  } catch (e) {
    console.error('Failed to fetch tools status:', e);
  } finally {
    tools.patch({ toolsLoading: false });
  }
}

async function fetchPendingJobs(): Promise<PendingToolUpdate[] | null> {
  try {
    const res = await fetch(`${API_BASE}/api/updates/pending`);
    if (!res.ok) return null;
    const data = await res.json() as unknown;
    return Array.isArray(data) ? data as PendingToolUpdate[] : null;
  } catch {
    return null;
  }
}

/** The AI tools on this computer and their newer versions. Asked only when the person presses Check, never on its own. */
export function useToolUpdates({ showToast, onUpdated }: { showToast: ShowToast; onUpdated: () => void }) {
  const state = useStore(tools);

  const updateTool = async (toolId: string) => {
    tools.patch({ updatingToolId: toolId });
    try {
      const res = await fetch(`${API_BASE}/api/updates/install`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ toolId }),
      });
      const data = await res.json() as {
        success?: boolean;
        deferred?: boolean;
        status?: PendingToolUpdate['status'];
        message?: string;
        output?: string;
        error?: string;
        prefetched?: boolean;
      };
      if (res.status === 202 && data.deferred && data.status) {
        const nextJob: PendingToolUpdate = {
          toolId,
          status: data.status,
          message: data.message || `Waiting for active ${toolId} work to finish before installing.`,
          ...(data.prefetched !== undefined ? { prefetched: data.prefetched } : {}),
          updatedAt: Date.now(),
        };
        tools.patch({
          pendingJobs: { ...tools.get().pendingJobs, [toolId]: nextJob },
        });
        showToast(nextJob.message, 'info');
      } else if (res.ok && data.success) {
        const nextPending = { ...tools.get().pendingJobs };
        delete nextPending[toolId];
        tools.patch({ pendingJobs: nextPending });
        showToast(`${toolId} updated successfully!\n\nOutput:\n${data.output}`, 'success');
        void checkTools(true);
        onUpdated();
      } else {
        showToast(`Error: ${data.error || 'Failed to update tool'}`, 'error');
      }
    } catch (e) {
      console.error(e);
      showToast('Network error when updating tool.', 'error');
    } finally {
      tools.patch({ updatingToolId: null });
    }
  };

  const cancelPendingUpdate = async (toolId: string) => {
    try {
      const res = await fetch(`${API_BASE}/api/updates/pending/${encodeURIComponent(toolId)}/cancel`, { method: 'POST' });
      if (!res.ok) {
        const data = await res.json().catch(() => ({})) as { error?: string };
        showToast(data.error || `Could not cancel pending update for ${toolId}.`, 'error');
        return;
      }
      const nextPending = { ...tools.get().pendingJobs };
      delete nextPending[toolId];
      tools.patch({ pendingJobs: nextPending });
      showToast(`Cancelled pending ${toolId} update.`, 'info');
    } catch {
      showToast(`Network error when cancelling pending update for ${toolId}.`, 'error');
    }
  };

  const hasActivePending = Object.values(state.pendingJobs).some((job) => ACTIVE_STATUSES.has(job.status));

  useEffect(() => {
    if (!hasActivePending) return;
    let cancelled = false;
    const poll = async () => {
      const listed = await fetchPendingJobs();
      if (cancelled || !listed) return;
      const previous = tools.get().pendingJobs;
      const next: Record<string, PendingToolUpdate> = {};
      for (const job of listed) {
        const prior = previous[job.toolId];
        if (ACTIVE_STATUSES.has(job.status)) {
          next[job.toolId] = job;
        } else if (prior && ACTIVE_STATUSES.has(prior.status)) {
          if (job.status === 'completed') {
            showToast(`${job.toolId} updated successfully!${job.output ? `\n\nOutput:\n${job.output}` : ''}`, 'success');
            void checkTools(true);
            onUpdated();
          } else if (job.status === 'failed') {
            showToast(`Error: ${job.error || job.message || 'Failed to update tool'}`, 'error');
          }
        }
      }
      tools.patch({ pendingJobs: next });
    };
    const timer = window.setInterval(() => { void poll(); }, 1500);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [hasActivePending, showToast, onUpdated]);

  return { ...state, checkTools, updateTool, cancelPendingUpdate };
}
