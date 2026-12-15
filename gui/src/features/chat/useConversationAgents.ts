import { useQuery } from '@tanstack/react-query';
import { useRef } from 'react';
import type { ChatAgentInfo } from '../../../../src/agent/conversation-types.js';
import { dashboardSessionFetch } from '../terminal/client.js';

export function useConversationAgents(conversationPath: string, enabled: boolean) {
  const path = `${conversationPath}/agents`;
  const refresh = useRef(false);
  const query = useQuery({
    queryKey: ['conversation-agents', path],
    enabled,
    retry: false,
    refetchOnWindowFocus: false,
    queryFn: async ({ signal }) => {
      const requestPath = refresh.current ? path + '?refresh=1' : path;
      refresh.current = false;
      const response = await dashboardSessionFetch(requestPath, { signal });
      if (!response.ok) throw new Error('Could not load agents.');
      return await response.json() as ChatAgentInfo[];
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
