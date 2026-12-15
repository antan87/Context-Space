import { useQuery } from '@tanstack/react-query';
import type { ChatAgentInfo } from '../../../../src/agent/conversation-types.js';
import { dashboardSessionFetch } from '../terminal/client.js';

export function useConversationAgents(conversationPath: string, enabled: boolean) {
  const path = `${conversationPath}/agents`;
  return useQuery({
    queryKey: ['conversation-agents', path],
    enabled,
    retry: false,
    refetchOnWindowFocus: false,
    queryFn: async ({ signal }) => {
      const response = await dashboardSessionFetch(path, { signal });
      if (!response.ok) throw new Error('Could not load agents.');
      return await response.json() as ChatAgentInfo[];
    },
  });
}
