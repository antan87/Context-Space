import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useLayoutEffect } from 'react';
import { waitingKey } from '../../app/waitingWork.js';
import { isEventBusConnected } from '../../lib/api/eventBus.js';
import { useEventBusConnected } from '../../lib/api/useAppEventBus.js';
import { readWhileShown } from '../../lib/api/hiddenQuery.js';
import { dashboardSessionFetch } from '../../lib/requests/terminals.js';
import { postConversationAction } from './conversationAction.js';
import { conversationPath } from './useConversationView.js';
import type { ConversationListItem } from '../../../../src/agent/conversation-summary.js';

/** Every conversation of a workspace. The menu and the conversation share one read. */
export const conversationListQuery = (branchName: string, busConnected = isEventBusConnected()) => ({
  queryKey: ['workspace-conversations', branchName],
  queryFn: async ({ signal }: { signal: AbortSignal }): Promise<ConversationListItem[]> => {
    const response = await dashboardSessionFetch(`${conversationPath(branchName)}/list`, { signal });
    const list: unknown = response.ok ? await response.json() : null;
    // The left menu draws this on every page, so an answer that is no list must not take the page down.
    if (!Array.isArray(list)) throw new Error('Conversations unavailable.');
    return list;
  },
  refetchInterval: busConnected ? (false as const) : 5_000,
  retry: false,
});

/** The last choice in each workspace that is not answered yet. Kept here, because a chat can be closed and opened meanwhile. */
const choices = new Map<string, { choice: object; answered: Promise<void> }>();

/**
 * Asks the server to show another conversation of the workspace. One request at a time, so the one chosen last is the
 * one that shows, also when the person goes back to the first before the second is there.
 */
export function useShowConversation(branchName: string, onError: (message: string) => void): (id: string) => void {
  const client = useQueryClient();
  return (id) => {
    const choice = {};
    const isLast = () => choices.get(branchName)?.choice === choice;
    const answered = (choices.get(branchName)?.answered ?? Promise.resolve()).then(async () => {
      if (!isLast()) return;
      try {
        await postConversationAction(conversationPath(branchName), id, { action: 'show' });
      } catch (reason) {
        if (isLast()) onError(reason instanceof Error ? reason.message : 'Could not open this conversation.');
      }
      if (isLast()) choices.delete(branchName);
      void client.invalidateQueries({ queryKey: conversationListQuery(branchName).queryKey });
      // What the one left behind waits for comes from this read from now on.
      void client.invalidateQueries({ queryKey: waitingKey });
    });
    choices.set(branchName, { choice, answered });
  };
}

/** Whether a conversation is in the menu. The list is read again when another one is shown: it may have taken the place of an unused one. */
export function useIsListed(branchName: string, active: boolean, shownId: string | null): (id: string) => boolean {
  const client = useQueryClient();
  const busConnected = useEventBusConnected();
  const { data } = useQuery({ ...conversationListQuery(branchName, busConnected), enabled: active, ...readWhileShown(active) });
  useLayoutEffect(() => {
    if (active) void client.invalidateQueries({ queryKey: conversationListQuery(branchName).queryKey });
  }, [client, branchName, active, shownId]);
  return (id) => data?.some((listed) => listed.id === id) ?? false;
}
