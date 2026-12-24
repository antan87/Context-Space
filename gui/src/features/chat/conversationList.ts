import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useLayoutEffect } from 'react';
import { dashboardSessionFetch } from '../terminal/client.js';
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

/** Whether a conversation is in the menu. The list is read again when another one is shown: it may have taken the place of an unused one. */
export function useIsListed(branchName: string, active: boolean, shownId: string | null): (id: string) => boolean {
  const client = useQueryClient();
  const { data } = useQuery({ ...conversationListQuery(branchName), enabled: active });
  useLayoutEffect(() => {
    void client.invalidateQueries({ queryKey: conversationListQuery(branchName).queryKey });
  }, [client, branchName, shownId]);
  return (id) => data?.some((listed) => listed.id === id) ?? false;
}
