/** What the open chats need to know about workspaces that are not on screen. */
import { keepPreviousData, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiFetch } from '../../lib/api/client.js';
import type { InputRequest, WorkGuidance } from '../../types.js';
import { fetchProgressFacts, progressFactsKey } from '../progress/progressRequests.js';
import type { RunningTerminal } from '../../lib/requests/terminals.js';
import { workingIn } from '../../components/sessions/liveSessions.js';
import { RUNNING_TERMINALS_KEY } from '../../lib/requests/useRunningTerminals.js';

/**
 * The newest "agent needs input" request in each named workspace (the open CLI
 * chats). Polls even when the window is in the background, because being away
 * is exactly when the user needs the alert.
 */
export function useInputRequests(workspaceIds: readonly string[]) {
  const ids = [...new Set(workspaceIds)].sort();
  return useQuery({
    queryKey: ['input-requests', ids],
    queryFn: async () => {
      const { requests } = await apiFetch<{ requests: InputRequest[] }>(
        `/api/attention?workspaces=${encodeURIComponent(ids.join(','))}`,
      );
      return requests;
    },
    enabled: ids.length > 0,
    refetchInterval: 4000,
    refetchIntervalInBackground: true,
    // Opening or closing a tab changes the key. Keep showing the last answer until
    // the new one arrives, or the indicators would blink off for a poll.
    placeholderData: keepPreviousData,
  });
}

/**
 * The facts and the goal of every open chat, for the tabs and the chat list. The strip polls the chat on screen every
 * 8 or 30 seconds; these are the others, read slowly and only while the chat is on screen, because a progress read looks
 * at every repository: every 30 seconds while an AI works there, every 5 minutes while none does, since every chat
 * opened stays open and each one would otherwise add its git work for good. Both use the strip's own cache keys, so the
 * chat on screen is never read twice, and switching to a chat reads its facts fresh.
 */
export function useOpenChatFacts(workspaceIds: readonly string[], enabled: boolean) {
  const queryClient = useQueryClient();
  const facts = useQueries({
    queries: workspaceIds.map((wsId) => ({
      queryKey: progressFactsKey(wsId),
      queryFn: ({ signal }: { signal: AbortSignal }) => fetchProgressFacts(wsId, signal),
      enabled,
      refetchInterval: () => (workingIn(queryClient.getQueryData<RunningTerminal[]>(RUNNING_TERMINALS_KEY), wsId, Date.now()) ? 30_000 : 300_000),
      staleTime: 10_000,
      retry: 1,
    })),
  });
  const guidance = useQueries({
    queries: workspaceIds.map((wsId) => ({
      queryKey: ['workspace-work', wsId],
      queryFn: async ({ signal }: { signal: AbortSignal }) => (await apiFetch<{ guidance: WorkGuidance }>(`/api/workspace/${encodeURIComponent(wsId)}/work`, { signal })).guidance,
      enabled,
      staleTime: 60_000,
      retry: 1,
    })),
  });
  return {
    facts: new Map(workspaceIds.map((wsId, index) => [wsId, facts[index]?.data] as const)),
    guidance: new Map(workspaceIds.map((wsId, index) => [wsId, guidance[index]?.data] as const)),
  };
}
