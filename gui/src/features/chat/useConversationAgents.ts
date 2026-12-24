import { useQuery } from '@tanstack/react-query';
import { useRef } from 'react';
import type { ChatAgentInfo } from '../../../../src/agent/conversation-types.js';
import { readWhileShown } from '../../lib/api/hiddenQuery.js';
import { dashboardSessionFetch } from '../terminal/client.js';

export function useConversationAgents(conversationPath: string, enabled: boolean) {
  const path = `${conversationPath}/agents`;
  const refresh = useRef(false);
  const query = useQuery<ChatAgentInfo[]>({
    queryKey: ['conversation-agents', path],
    // Both surfaces share a query. Preserve its error when the second surface
    // becomes ready, so the person can retry from either surface.
    enabled: query => enabled && query.state.status !== 'error',
    ...readWhileShown(enabled),
    retry: false,
    staleTime: 30_000,
    refetchOnWindowFocus: false,
    queryFn: async ({ signal }) => {
      const requestPath = refresh.current ? path + '?refresh=1' : path;
      refresh.current = false;
      const response = await dashboardSessionFetch(requestPath, { signal });
      if (!response.ok) throw new Error('Could not load agents.');
      const agents: unknown = await response.json();
      if (!Array.isArray(agents)) throw new Error('Could not load agents.');
      return agents as ChatAgentInfo[];
    },
  });
  return {
    ...query,
    checkAgain: () => {
      refresh.current = true;
      return query.refetch();
    },
  };
}
