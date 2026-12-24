/** The workspaces themselves: the list, their state, making one and refreshing one. */
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  Feature,
  WorkspaceLifecycle,
  WorkspaceMode,
  WorkspaceRepoVerification,
  WorkspaceStatus,
  WorkspaceVerificationReport,
} from '../../types.js';
import { apiFetch } from './client.js';

export function useWorkspaces() {
  return useQuery({
    queryKey: ['workspaces'],
    queryFn: ({ signal }) => apiFetch<Feature[]>('/api/workspaces', { signal }),
  });
}

export interface WorkspaceStatusPage {
  statuses: Record<string, WorkspaceStatus>;
  total: number;
  nextOffset: number | null;
  snapshot: string;
}

/** Check workspace Git status in bounded batches so the shell can render early. */
export function useWorkspacesStatus(options: { enabled?: boolean; intervalMs?: number | false } = {}) {
  return useInfiniteQuery({
    queryKey: ['workspaces-status'],
    queryFn: ({ pageParam, signal }) => apiFetch<WorkspaceStatusPage>(`/api/workspaces/status?offset=${pageParam.offset}&limit=24${pageParam.snapshot ? `&snapshot=${encodeURIComponent(pageParam.snapshot)}` : ''}`, { signal }),
    initialPageParam: { offset: 0, snapshot: '' },
    getNextPageParam: (page) => page.nextOffset === null ? undefined : { offset: page.nextOffset, snapshot: page.snapshot },
    enabled: options.enabled ?? true,
    refetchInterval: options.intervalMs ?? false,
  });
}

export interface CreateWorkspacePayload {
  flowType?: 'quick' | 'feature' | 'epic';
  workType?: 'bug' | 'feature' | 'performance' | 'refactor' | 'rewrite';
  mode?: WorkspaceMode;
  projectId?: string;
  /** Human-readable workspace name; also used for the in-place workspace id. */
  name?: string;
  branchName?: string;
  description?: string;
  repos: Array<{ name: string; path: string; defaultBranch: string; existingBranch?: string }>;
  assistants: string[];
  teamworkInstructions?: string;
  autoUpdateBase?: boolean;
  enabledSkills?: string[];
  enabledAgents?: string[];
  enabledCategories?: string[];
  /** Skills left out of a chosen category. */
  disabledSkills?: string[];
  domainPacks?: string[];
  organizationId?: string;
}

export function useCreateWorkspace() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (payload: CreateWorkspacePayload) =>
      apiFetch<{ success: boolean; jobId: string }>('/api/workspace', {
        method: 'POST',
        body: JSON.stringify(payload),
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['workspaces'] });
      queryClient.invalidateQueries({ queryKey: ['workspaces-status'] });
    },
  });
}

export function useRefreshWorkspace() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ workspaceId, force }: { workspaceId: string; force?: boolean }) =>
      apiFetch<{ report: unknown }>(`/api/workspace/${encodeURIComponent(workspaceId)}/refresh`, {
        method: 'POST',
        body: JSON.stringify({ force }),
      }),
    onSuccess: (_data, variables) => {
      queryClient.invalidateQueries({ queryKey: ['workspaces'] });
      queryClient.invalidateQueries({ queryKey: ['workspace-skills', variables.workspaceId] });
      queryClient.invalidateQueries({ queryKey: ['skills', variables.workspaceId] });
      queryClient.invalidateQueries({ queryKey: ['workspaces-status'] });
    },
  });
}

export interface WorkspaceLifecycleResponse {
  lifecycle: WorkspaceLifecycle;
  report?: WorkspaceVerificationReport | null;
  repoVerifications?: WorkspaceRepoVerification[];
  plan?: string;
}

export function useWorkspaceLifecycle(wsId: string | null, options: { retry?: false } = {}) {
  return useQuery({
    queryKey: ['workspace-lifecycle', wsId],
    queryFn: async ({ signal }) => {
      // Without the branch fleet (several git processes per repository): only the Plan tab's checks show it, and ask for it.
      const data = await apiFetch<WorkspaceLifecycleResponse>(
        `/api/workspace/${encodeURIComponent(wsId!)}/lifecycle`, { signal }
      );
      return data;
    },
    enabled: Boolean(wsId),
    staleTime: 10_000,
    retry: options.retry,
  });
}

export const legacyWorkspaceKey = (wsId: string | null) => ['workspace-is-legacy', wsId] as const;

/** Whether a workspace still has the format from before the product was renamed. Only upgrading it changes the answer, so it is asked once. */
export function useIsLegacyWorkspace(wsId: string | null) {
  return useQuery({
    queryKey: legacyWorkspaceKey(wsId),
    queryFn: async ({ signal }) => (await apiFetch<{ isLegacy?: boolean }>(`/api/workspace/${encodeURIComponent(wsId!)}/migration-status`, { signal })).isLegacy === true,
    enabled: Boolean(wsId),
    staleTime: Infinity,
    gcTime: Infinity,
    retry: false,
  });
}
