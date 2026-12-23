import { API_BASE } from '../../lib/apiBase.js';
import { createStore, useStore } from '../../lib/smallStore.js';
import type { ToolStatus } from '../../types.js';

type ShowToast = (message: string, type?: 'success' | 'error' | 'info') => void;

/** An update runs on when Settings is left, and its button still says so on return. */
const tools = createStore<{ toolsStatus: ToolStatus[]; toolsLoading: boolean; updatingToolId: string | null }>({
  toolsStatus: [], toolsLoading: false, updatingToolId: null,
});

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

/** The AI tools on this computer and their newer versions. Asked only when the person presses Check, never on its own. */
export function useToolUpdates({ showToast, onUpdated }: { showToast: ShowToast; onUpdated: () => void }) {
  const updateTool = async (toolId: string) => {
    tools.patch({ updatingToolId: toolId });
    try {
      const res = await fetch(`${API_BASE}/api/updates/install`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ toolId }),
      });
      const data = await res.json();
      if (res.ok && data.success) {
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
  return { ...useStore(tools), checkTools, updateTool };
}
