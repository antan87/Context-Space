/** The agents in the library. */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiFetch } from '../../lib/api/client.js';
import type { CodexAgentItem } from '../../types.js';

export function useAgents() {
  return useQuery({
    queryKey: ['codex-agents'],
    queryFn: async ({ signal }) => {
      const data = await apiFetch<{ agents: CodexAgentItem[] }>('/api/agents', { signal });
      return data.agents;
    },
  });
}

export function useSaveAgent() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (agent: Omit<CodexAgentItem, 'custom' | 'sourcePath'>) =>
      apiFetch<{ success: boolean; agent: CodexAgentItem }>('/api/agents', {
        method: 'POST',
        body: JSON.stringify(agent),
      }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['codex-agents'] }),
  });
}

export function useImportAgent() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ toml, category }: { toml: string; category?: string }) =>
      apiFetch<{ success: boolean; agent: CodexAgentItem }>('/api/agents/import', {
        method: 'POST',
        body: JSON.stringify({ toml, category }),
      }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['codex-agents'] }),
  });
}

export function useDeleteAgent() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      apiFetch<{ success: boolean }>(`/api/agents/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['codex-agents'] }),
  });
}
