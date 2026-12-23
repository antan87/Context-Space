/** Domain categories and the rules a workspace follows. */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiFetch } from '../../lib/api/client.js';
import type { DomainPack, WorkspaceCategoryRules } from '../../types.js';

export function useDomainPacks() {
  return useQuery({
    queryKey: ['domain-packs'],
    queryFn: async ({ signal }) => {
      const res = await apiFetch<{ domainPacks: DomainPack[] }>('/api/enterprise/domain-packs', { signal });
      return res?.domainPacks ?? [];
    },
  });
}

/** The rules a workspace follows: its organization's, and those of the categories assigned to it. */
export function useWorkspaceDomainRules(wsId: string) {
  return useQuery({
    queryKey: ['workspace-domain-packs', wsId],
    queryFn: ({ signal }) => apiFetch<WorkspaceCategoryRules>(`/api/workspace/${encodeURIComponent(wsId)}/domain-packs`, { signal }),
    retry: false,
  });
}

export function useCreateDomainPack() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (pack: DomainPack) =>
      apiFetch<{ success: boolean; domainPack: DomainPack }>('/api/enterprise/domain-packs', {
        method: 'POST',
        body: JSON.stringify(pack),
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['domain-packs'] });
      queryClient.invalidateQueries({ queryKey: ['workspace-domain-packs'] });
    },
  });
}

export function useSaveDomainPack() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (pack: Partial<DomainPack> & { id: string; name: string }) =>
      apiFetch<{ success: boolean; domainPack: DomainPack }>(`/api/enterprise/domain-packs/${encodeURIComponent(pack.id)}`, {
        method: 'PUT',
        body: JSON.stringify(pack),
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['domain-packs'] });
      queryClient.invalidateQueries({ queryKey: ['workspace-domain-packs'] });
    },
  });
}

export function useDeleteDomainPack() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      apiFetch<{ success: boolean }>(`/api/enterprise/domain-packs/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['domain-packs'] });
      queryClient.invalidateQueries({ queryKey: ['workspace-domain-packs'] });
    },
  });
}
