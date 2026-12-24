import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useLayoutEffect, useRef } from 'react';
import { waitingKey } from '../../app/waitingWork.js';
import { dashboardSessionFetch } from '../terminal/client.js';
import { postConversationAction } from './conversationAction.js';
import { conversationPath } from './useConversationView.js';
import type { ConversationListItem } from '../../../../src/agent/conversation-summary.js';

/** Every conversation of a workspace. The menu and the conversation share one read. */
export const conversationListQuery = (branchName: string) => ({
  queryKey: ['workspace-conversations', branchName],
  queryFn: async ({ signal }: { signal: AbortSignal }): Promise<ConversationListItem[]> => {
    const response = await dashboardSessionFetch(`${conversationPath(branchName)}/list`, { signal });
    const list: unknown = response.ok ? await response.json() : null;
    // The left menu draws this on every page, so an answer that is no list must not take the page down.
    if (!Array.isArray(list)) throw new Error('Conversations unavailable.');
    return list;
  },
  refetchInterval: 5_000,
  retry: false,
});

/**
 * Asks the server to show another conversation of the workspace. One request at a time, so the one chosen last is the
 * one that shows, also when the person goes back to the first before the second is there.
 */
export function useShowConversation(branchName: string, onError: (message: string) => void): (id: string) => void {
  const client = useQueryClient();
  const last = useRef<string>(undefined);
  const underWay = useRef(Promise.resolve());
  return (id) => {
    last.current = id;
    underWay.current = underWay.current.then(async () => {
      if (last.current !== id) return;
      try {
        await postConversationAction(conversationPath(branchName), id, { action: 'show' });
      } catch (reason) {
        if (last.current === id) onError(reason instanceof Error ? reason.message : 'Could not open this conversation.');
      }
      void client.invalidateQueries({ queryKey: conversationListQuery(branchName).queryKey });
      // What the one left behind waits for comes from this read from now on.
      void client.invalidateQueries({ queryKey: waitingKey });
    });
  };
}

/** Whether a conversation is in the menu. The list is read again when another one is shown: it may have taken the place of an unused one. */
export function useIsListed(branchName: string, active: boolean, shownId: string | null): (id: string) => boolean {
  const client = useQueryClient();
  const { data } = useQuery({ ...conversationListQuery(branchName), enabled: active });
  useLayoutEffect(() => {
    void client.invalidateQueries({ queryKey: conversationListQuery(branchName).queryKey });
  }, [client, branchName, shownId]);
  return (id) => data?.some((listed) => listed.id === id) ?? false;
}
