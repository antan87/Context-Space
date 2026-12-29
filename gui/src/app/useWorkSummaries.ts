import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { dashboardSessionFetch } from '../features/terminal/client.js';
import { useEventBusConnected } from '../lib/api/useAppEventBus.js';
import { workspaceQueries } from './workspaceQueries.js';
import type { WorkSummary } from '../../../src/agent/conversation-summary.js';

/** Keep a 30 s safety poll while SSE is connected so CLI activity/aging stays fresh in the workspace menu. */
export function workSummariesRefetchInterval(busConnected: boolean): number {
  return busConnected ? 30_000 : 10_000;
}

/** What the AIs of these workspaces do, by workspace, in as few requests as fit. One where no AI has worked is not in it. */
export function useWorkSummaries(ids: string[], enabled: boolean) {
  const busConnected = useEventBusConnected();
  return useQuery({
    queryKey: ['workspace-summaries', ids],
    enabled: enabled && ids.length > 0,
    refetchInterval: workSummariesRefetchInterval(busConnected),
    placeholderData: keepPreviousData,
    retry: false,
    queryFn: async ({ signal }): Promise<Record<string, WorkSummary>> => {
      const summaries: Record<string, WorkSummary> = {};
      for (const query of workspaceQueries(ids)) {
        const response = await dashboardSessionFetch('/api/conversations/summaries?' + query, { signal });
        if (!response.ok) throw new Error('Could not check conversations.');
        Object.assign(summaries, await response.json());
      }
      return summaries;
    },
  });
}
