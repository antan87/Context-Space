import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiFetch } from '../../lib/api/client.js';
import { useEventBusConnected } from '../../lib/api/useAppEventBus.js';
import { markWorkspaceData } from '../../lib/api/workspaceDataMark.js';
import { repoChangesKey } from '../../lib/requests/useRepoChanges.js';
import type { AISession, OpenQuestion, WorkspaceVerificationReport } from '../../types.js';
import { progressFactsKey } from '../progress/progressRequests.js';
import { useSkills, useWorkspaceSkills } from '../skills/skillRequests.js';
import { summarySource, type SummarySource } from './workspaceSummaryModel.js';

export const waitingQuestionsKey = (workspace: string) => ['workspace-waiting-questions', workspace] as const;

export function useWaitingQuestions(workspace: string) {
  const busConnected = useEventBusConnected();
  return useQuery({
    queryKey: waitingQuestionsKey(workspace),
    queryFn: async ({ signal }) => {
      const result = await apiFetch<{ openQuestions: OpenQuestion[] }>(`/api/workspace/${encodeURIComponent(workspace)}/questions?waiting=1`, { signal });
      if (!Array.isArray(result.openQuestions)) throw new Error('Could not read the waiting questions');
      return result.openQuestions;
    },
    refetchInterval: busConnected ? 30_000 : 10_000,
    retry: false,
  });
}

export function useSummarySessions(workspace: string) {
  return useQuery({
    queryKey: ['workspace-summary-sessions', workspace],
    queryFn: async ({ signal }) => {
      const result = await apiFetch<{ sessions: AISession[] }>(`/api/workspace/${encodeURIComponent(workspace)}/sessions?newest=1`, { signal });
      if (!Array.isArray(result.sessions)) throw new Error('Could not read the recent chats');
      markWorkspaceData(workspace, 'sessions', signal);
      return result.sessions;
    },
    staleTime: 30_000,
    retry: false,
  });
}

export function useRerunWorkspaceTests(workspace: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ repoName }: { repoName: string }) =>
      apiFetch<{ report: WorkspaceVerificationReport }>(`/api/workspace/${encodeURIComponent(workspace)}/verify`, {
        method: 'POST', body: JSON.stringify({ repoName, allowDirty: true }),
      }),
    onSettled: async () => {
      await Promise.all([
        client.invalidateQueries({ queryKey: ['workspace-lifecycle', workspace] }),
        client.invalidateQueries({ queryKey: repoChangesKey(workspace) }),
        client.invalidateQueries({ queryKey: ['workspace-progression', workspace] }),
        client.invalidateQueries({ queryKey: progressFactsKey(workspace) }),
      ]);
    },
  });
}

/** The skills the tools can read in the workspace now, whether they came by category or one by one. */
export function useActiveSkillNames(workspace: string): SummarySource<string[]> {
  const installed = useWorkspaceSkills(workspace);
  const catalog = useSkills(workspace);
  return summarySource({
    isError: installed.isError || catalog.isError,
    isPending: installed.isPending || catalog.isPending,
    data: (catalog.data ?? []).filter((skill) => installed.data?.installedSkills.includes(skill.id)).map((skill) => skill.title || skill.name),
  });
}
