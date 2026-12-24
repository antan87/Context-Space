import { useCallback } from 'react';
import type { AskLine } from '../../features/board/askText.js';
import type { LineRange } from '../../features/board/lineNotes.js';
import { chatLayout } from '../../features/chat/chatLayout.js';
import { floatingChatStore } from '../../features/chat/floatingChatStore.js';
import { focusWorkspaceChat } from '../../features/chat/focusChat.js';
import { workspaceDraftKeys } from '../../lib/draftStorage.js';
import type { Feature } from '../../types.js';
import { askDraft } from './askDraft.js';

/** Puts a question in the workspace's chat, unsent, and shows the chat: beside what is open when there is room, else in its place. */
export function useAsk(workspace: Feature, roomBeside: boolean) {
  const askInChat = useCallback(async (message: string, onSaved?: () => void, preserveFocus = false) => {
    if (roomBeside) chatLayout.setHidden(false);
    floatingChatStore.openDraft(workspace.branchName, message, !roomBeside, workspaceDraftKeys(workspace).current, onSaved);
    if (!preserveFocus) focusWorkspaceChat(workspace.branchName);
    return true;
  }, [workspace, roomBeside]);

  const askAbout = useCallback((context: string | AskLine, range?: LineRange) => {
    const { text, preserveFocus } = askDraft(context, range);
    return askInChat(text, undefined, preserveFocus);
  }, [askInChat]);

  return { askInChat, askAbout };
}

export type Ask = ReturnType<typeof useAsk>;
