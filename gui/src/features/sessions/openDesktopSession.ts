import { apiFetch } from '../../lib/api/client.js';
import { safeCopyToClipboard } from '../../lib/clipboard.js';
import { HARNESS_LOOK, harnessLook } from '../../harnesses/catalogue.js';
import type { Feature } from '../../types.js';

type ShowToast = (message: string, type?: 'success' | 'error' | 'info') => void;

/** The command that continues a saved session in a terminal. An agent the app does not know gets the default harness's. */
export function resumeCommand(assistant: string, sessionId: string): string {
  return (harnessLook(assistant) ?? HARNESS_LOOK.antigravity).resumeCommand(sessionId);
}

/** Opens a saved session in the tool's own app. For a tool without one that can, the resume command is copied. */
export async function openDesktopSession(ws: Feature, sessionId: string, assistant: string, showToast: ShowToast): Promise<boolean> {
  const look = harnessLook(assistant);
  if (!look?.app?.opensSessions) {
    const cmd = resumeCommand(assistant, sessionId);
    await safeCopyToClipboard(cmd);
    showToast(`Copied ${look?.name ?? assistant} resume command to clipboard:\n\n${cmd}`, 'info');
    return true;
  }

  try {
    await apiFetch(`/api/workspace/${encodeURIComponent(ws.branchName)}/launch`, {
      method: 'POST',
      body: JSON.stringify({
        targetId: look.app.targetId,
        action: 'resume',
        sessionId,
      }),
    });
    showToast(`Sent the existing session to ${look.name} ${look.app.name}.`, 'success');
    return true;
  } catch (error) {
    showToast(error instanceof Error ? error.message : String(error), 'error');
    return false;
  }
}
