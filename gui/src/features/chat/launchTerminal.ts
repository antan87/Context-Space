/** Opens an AI tool in the chat, or a command in a terminal of its own. */
import { useMutation } from '@tanstack/react-query';
import { apiFetch } from '../../lib/api/client.js';
import { floatingChatStore } from '../../lib/places/floatingChatStore.js';

export interface LaunchTerminalPayload {
  workspaceId: string;
  command?: string;
  assistant?: string;
  sessionId?: string;
  title?: string;
  cwd?: string;
}

export function useLaunchTerminal() {
  return useMutation({
    mutationFn: async ({ workspaceId, ...payload }: LaunchTerminalPayload) => {
      if (payload.assistant) {
        floatingChatStore.openTerminal(workspaceId, payload.assistant, payload.sessionId, payload.cwd);
        return { success: true, command: payload.assistant };
      }
      return apiFetch<{ success: boolean; command: string }>(`/api/workspace/${encodeURIComponent(workspaceId)}/terminal`, {
        method: 'POST', body: JSON.stringify(payload),
      });
    },
  });
}
