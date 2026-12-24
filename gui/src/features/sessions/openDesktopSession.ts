import { apiFetch } from '../../lib/api/client.js';
import { safeCopyToClipboard } from '../../lib/clipboard.js';
import type { Feature } from '../../types.js';

type ShowToast = (message: string, type?: 'success' | 'error' | 'info') => void;

/** Opens a saved session in the tool's own app. Only Codex has one; for the others the resume command is copied. */
export async function openDesktopSession(ws: Feature, sessionId: string, assistant: string, showToast: ShowToast): Promise<boolean> {
  if (assistant !== 'codex') {
    const cmd = assistant === 'claude'
      ? `claude --resume ${sessionId}`
      : assistant === 'copilot'
        ? `copilot --resume ${sessionId}`
        : assistant === 'cursor'
          ? `cursor-agent --resume ${sessionId}`
          : assistant === 'pi'
            ? `pi --session ${sessionId}`
            : `agy --conversation ${sessionId}`;
    await safeCopyToClipboard(cmd);
    showToast(`Copied ${assistant} resume command to clipboard:\n\n${cmd}`, 'info');
    return true;
  }

  try {
    await apiFetch(`/api/workspace/${encodeURIComponent(ws.branchName)}/launch`, {
      method: 'POST',
      body: JSON.stringify({
        targetId: 'codex-desktop',
        action: 'resume',
        sessionId,
      }),
    });
    showToast('Sent the existing session to Codex Desktop.', 'success');
    return true;
  } catch (error) {
    showToast(error instanceof Error ? error.message : String(error), 'error');
    return false;
  }
}
