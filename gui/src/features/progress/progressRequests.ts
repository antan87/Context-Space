/** How far a workspace is: its assignment, its milestones and its open questions. */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiFetch } from '../../lib/api/client.js';
import { readWhileShown } from '../../lib/api/hiddenQuery.js';
import type { ProgressFacts, WorkGuidance, WorkspaceLifecycle } from '../../types.js';
import { workingIn } from '../../components/sessions/liveSessions.js';
import { RUNNING_TERMINALS_KEY } from '../../lib/requests/useRunningTerminals.js';
import { planFileKey } from '../plan/planFile.js';
import type { RunningTerminal } from '../../lib/requests/terminals.js';

/** The workspace's current AI assignment (stage, objective) and documents. */
export function useWorkGuidance(wsId: string | null) {
  return useQuery({
    queryKey: ['workspace-work', wsId],
    queryFn: async ({ signal }) => (await apiFetch<{ guidance: WorkGuidance }>(`/api/workspace/${encodeURIComponent(wsId!)}/work`, { signal })).guidance,
    enabled: Boolean(wsId),
    staleTime: 10_000,
  });
}

export const progressFactsKey = (wsId: string | null) => ['progress-facts', wsId] as const;

export const fetchProgressFacts = async (wsId: string, signal?: AbortSignal) =>
  (await apiFetch<{ facts: ProgressFacts }>(`/api/workspace/${encodeURIComponent(wsId)}/progress-facts`, { signal })).facts;

/** How often the strip reads progress facts while an AI in the workspace is working, and while none is. */
export const PROGRESS_FACTS_WORKING_MS = 8_000;

export const PROGRESS_FACTS_IDLE_MS = 30_000;

/**
 * Checkable progress facts: milestones (with reopened work), open questions, changed
 * files and the last check. Polled only while the workspace is on screen; the live
 * feed asks for a fresh read the moment something changes.
 */
export function useProgressFacts(wsId: string | null, active: boolean) {
  const queryClient = useQueryClient();
  return useQuery({
    queryKey: progressFactsKey(wsId),
    queryFn: ({ signal }) => fetchProgressFacts(wsId!, signal),
    enabled: Boolean(wsId) && active,
    ...readWhileShown(active),
    // Each read runs git status on every repository, slow on a big repository and on Windows, so it waits longer while
    // no AI in the workspace is working. The list of running terminals is already polled, and reading it costs nothing.
    refetchInterval: () => workingIn(queryClient.getQueryData<RunningTerminal[]>(RUNNING_TERMINALS_KEY), wsId ?? '', Date.now())
      ? PROGRESS_FACTS_WORKING_MS : PROGRESS_FACTS_IDLE_MS,
    staleTime: 3000,
    // The strip is on screen all the time, so a failure is reported after one quick retry rather than after three slow ones.
    retry: 1,
    retryDelay: 1000,
  });
}

/** Sends a finished milestone back for rework. This is the developer's own action, so it is recorded as theirs. */
export function useReopenMilestone(wsId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: { stepId: string; reason: string }) => apiFetch<{ lifecycle: WorkspaceLifecycle }>(
      `/api/workspace/${encodeURIComponent(wsId)}/lifecycle/reopen`,
      { method: 'POST', body: JSON.stringify(input) },
    ),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: progressFactsKey(wsId) });
      void queryClient.invalidateQueries({ queryKey: ['workspace-lifecycle', wsId] });
      void queryClient.invalidateQueries({ queryKey: ['workspace-work', wsId] });
    },
  });
}

/** Marks every question the AI has asked so far as answered. Replies typed into the chat never reach the ledger. */
export function useAcknowledgeQuestions(wsId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => apiFetch<unknown>(`/api/workspace/${encodeURIComponent(wsId)}/input-requests/acknowledge`, { method: 'POST' }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: progressFactsKey(wsId) });
      void queryClient.invalidateQueries({ queryKey: ['input-requests'] });
      void queryClient.invalidateQueries({ queryKey: ['workspace-waiting-questions', wsId] });
      // The same questions in the plan were answered too.
      void queryClient.invalidateQueries({ queryKey: planFileKey(wsId) });
    },
  });
}
