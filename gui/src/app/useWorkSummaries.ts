import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { dashboardSessionFetch } from '../features/terminal/client.js';
import type { ConversationSummary } from '../../../src/agent/conversation-summary.js';

/** The server answers for so many at once, and takes no address over 16 KB: long names go in more requests. */
const MOST_IDS = 100;
const MOST_CHARACTERS = 8_000;

export function summaryQueries(ids: readonly string[]): string[] {
  const queries: string[] = [];
  let query = '';
  let count = 0;
  for (const id of ids) {
    const next = String(new URLSearchParams({ workspace: id }));
    if (count === MOST_IDS || (count > 0 && query.length + next.length >= MOST_CHARACTERS)) {
      queries.push(query);
      query = '';
      count = 0;
    }
    query += (count ? '&' : '') + next;
    count += 1;
  }
  return count ? [...queries, query] : queries;
}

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
      for (const query of summaryQueries(ids)) {
        const response = await dashboardSessionFetch('/api/conversations/summaries?' + query, { signal });
        if (!response.ok) throw new Error('Could not check conversations.');
        Object.assign(summaries, await response.json());
      }
      return summaries;
    },
  });
}
