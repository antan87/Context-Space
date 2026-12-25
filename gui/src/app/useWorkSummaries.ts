import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { dashboardSessionFetch } from '../features/terminal/client.js';
import { workspaceQueries } from './workspaceQueries.js';
import type { ConversationSummary } from '../../../src/agent/conversation-summary.js';

/** What the chats of these workspaces do, by workspace, in as few requests as fit. One without a chat is not in it. */
export function useWorkSummaries(ids: string[], enabled: boolean) {
  return useQuery({
    queryKey: ['workspace-summaries', ids],
    enabled: enabled && ids.length > 0,
    refetchInterval: 10_000,
    placeholderData: keepPreviousData,
    retry: false,
    queryFn: async ({ signal }): Promise<Record<string, ConversationSummary>> => {
      const summaries: Record<string, ConversationSummary> = {};
      for (const query of workspaceQueries(ids)) {
        const response = await dashboardSessionFetch('/api/conversations/summaries?' + query, { signal });
        if (!response.ok) throw new Error('Could not check conversations.');
        Object.assign(summaries, await response.json());
      }
      return summaries;
    },
  });
}
