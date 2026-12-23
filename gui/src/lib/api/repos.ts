/** The repositories on this computer, before they belong to a workspace. */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { RepoBranches } from '../../../../src/shared/commits.js';
import type { FastForwardResult, RepoFreshness, RepoInfo } from '../../types.js';
import { apiFetch } from './client.js';

export function useRepos() {
  return useQuery({
    queryKey: ['repos'],
    queryFn: ({ signal }) => apiFetch<RepoInfo[]>('/api/repos', { signal }),
  });
}

/** Branches of one repo, for existing-branch suggestions. Lazy via `enabled`. */
export function useRepoBranches(repoPath: string, enabled: boolean) {
  return useQuery({
    queryKey: ['repo-branches', repoPath],
    queryFn: ({ signal }) => apiFetch<RepoBranches>(`/api/repos/branches?path=${encodeURIComponent(repoPath)}`, { signal }),
    enabled,
    staleTime: 60_000,
  });
}

/** Freshness for a batch of repositories. */
export function useReposFreshness(repos: Array<{ path: string; branch?: string }>, enabled = true) {
  return useQuery({
    queryKey: ['repos-freshness', repos],
    queryFn: ({ signal }) =>
      apiFetch<RepoFreshness[]>('/api/repos/freshness', {
        signal,
        method: 'POST',
        body: JSON.stringify({ repos }),
      }),
    enabled: enabled && repos.length > 0,
    staleTime: 30_000,
  });
}

/** Pulls and fast-forwards base repository branches to remote tracking. */
export function usePullRepos() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (params: { path?: string; branch?: string; repos?: Array<{ path: string; branch?: string }> }) =>
      apiFetch<{ success: boolean; results: FastForwardResult[] }>('/api/repos/pull', {
        method: 'POST',
        body: JSON.stringify(params),
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['repo-freshness'] });
      queryClient.invalidateQueries({ queryKey: ['repos-freshness'] });
    },
  });
}

/** Scaffolds a brand-new local git repository in the dev directory. */
export function useCreateRepo() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (name: string) =>
      apiFetch<{ success: boolean; repo: RepoInfo }>('/api/repos/new', {
        method: 'POST',
        body: JSON.stringify({ name }),
      }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['repos'] }),
  });
}
