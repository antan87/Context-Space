import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { dashboardSessionFetch } from '../features/terminal/client.js';
import type { ConversationSummary } from '../../../src/agent/conversation-summary.js';

/** What the chats of these workspaces do, by workspace: one request for up to 100 of them. One without a chat is not in it. */
export function useWorkSummaries(ids: string[], enabled: boolean) {
  return useQuery({
    queryKey: ['workspace-summaries', ids],
    enabled: enabled && ids.length > 0,
    refetchInterval: 10_000,
    placeholderData: keepPreviousData,
    retry: false,
    queryFn: async ({ signal }): Promise<Record<string, ConversationSummary>> => {
      const summaries: Record<string, ConversationSummary> = {};
      for (let i = 0; i < ids.length; i += 100) {
        const query = new URLSearchParams(ids.slice(i, i + 100).map((id) => ['workspace', id]));
        const response = await dashboardSessionFetch('/api/conversations/summaries?' + query, { signal });
        if (!response.ok) throw new Error('Could not check conversations.');
        Object.assign(summaries, await response.json());
      }
      return summaries;
    },
  });
}
