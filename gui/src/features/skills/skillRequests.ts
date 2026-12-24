/** Skills and their categories, in the library and in a workspace. */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { QuarantineEntry as QuarantineEntryItem } from '../../../../src/shared/setup.js';
import { apiFetch } from '../../lib/api/client.js';
import type { SkillCategory, SkillDiagnosticItem, SkillItem, WorkspaceSkillsConfig, WorkspaceSkillsState } from '../../types.js';

export function useSkillCategories() {
  return useQuery({
    queryKey: ['skill-categories'],
    queryFn: async ({ signal }) => {
      const data = await apiFetch<{ categories: SkillCategory[] }>('/api/skills/categories', { signal });
      return data.categories;
    },
  });
}

export function useSaveSkillCategory() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (category: Partial<SkillCategory> & { name: string }) =>
      apiFetch<{ success: boolean; category: SkillCategory }>('/api/skills/categories', {
        method: 'POST',
        body: JSON.stringify(category),
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['skill-categories'] });
      queryClient.invalidateQueries({ queryKey: ['skills'] });
    },
  });
}

export function useDeleteSkillCategory() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      apiFetch<{ success: boolean }>(`/api/skills/categories/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['skill-categories'] });
      queryClient.invalidateQueries({ queryKey: ['skills'] });
    },
  });
}

function skillCatalogOptions(workspaceId?: string) {
  return {
    queryKey: ['skills', workspaceId],
    queryFn: ({ signal }: { signal: AbortSignal }) => apiFetch<{ skills: SkillItem[]; diagnostics?: SkillDiagnosticItem[] }>(workspaceId ? `/api/skills?workspace=${encodeURIComponent(workspaceId)}` : '/api/skills', { signal }),
  };
}

/** Skills that did not load or need attention. No workspace id means the global catalog. */
export function useSkillDiagnostics(workspaceId?: string) {
  return useQuery({ ...skillCatalogOptions(workspaceId), select: (data) => data.diagnostics ?? [] });
}

export function useSkills(workspaceId?: string) {
  return useQuery({ ...skillCatalogOptions(workspaceId), select: (data) => data.skills });
}

export function useSaveSkill() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (skill: Partial<SkillItem> & { name: string; content: string; workspaceId?: string; workspace?: string; scope?: 'global' | 'workspace' }) =>
      apiFetch<{ success: boolean; skill: SkillItem }>('/api/skills', {
        method: 'POST',
        body: JSON.stringify(skill),
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['skills'] });
      queryClient.invalidateQueries({ queryKey: ['skill-categories'] });
      queryClient.invalidateQueries({ queryKey: ['workspace-skills'] });
    },
  });
}

export function useQuarantinedHarnessSkills() {
  return useQuery({
    queryKey: ['harness-skills', 'quarantine'],
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      apiFetch<{ entries: QuarantineEntryItem[] }>('/api/harness-skills/quarantine', { signal }),
  });
}

function useHarnessSkillAction(action: 'quarantine' | 'restore') {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      apiFetch<{ success: boolean }>(`/api/harness-skills/${encodeURIComponent(id)}/${action}`, { method: 'POST' }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['skills'] });
      queryClient.invalidateQueries({ queryKey: ['harness-skills'] });
      queryClient.invalidateQueries({ queryKey: ['workspace-skills'] });
    },
  });
}

export function useQuarantineHarnessSkill() {
  return useHarnessSkillAction('quarantine');
}

export function useRestoreHarnessSkill() {
  return useHarnessSkillAction('restore');
}

export function useRevealSkillFolder() {
  return useMutation({
    mutationFn: (skill: Pick<SkillItem, 'id' | 'source'>) =>
      apiFetch<{ success: boolean; folder: string }>('/api/skills/reveal', {
        method: 'POST',
        body: JSON.stringify({ id: skill.id, root: skill.source?.root }),
      }),
  });
}

export function useDeleteSkill() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (arg: string | { id: string; workspaceId?: string }) => {
      const id = typeof arg === 'string' ? arg : arg.id;
      const ws = typeof arg === 'string' ? undefined : arg.workspaceId;
      const url = ws
        ? `/api/skills/${encodeURIComponent(id)}?workspace=${encodeURIComponent(ws)}`
        : `/api/skills/${encodeURIComponent(id)}`;
      return apiFetch<{ success: boolean }>(url, {
        method: 'DELETE',
      });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['skills'] });
      queryClient.invalidateQueries({ queryKey: ['workspace-skills'] });
    },
  });
}

export function useWorkspaceSkills(wsId: string | null) {
  return useQuery({
    queryKey: ['workspace-skills', wsId],
    queryFn: async ({ signal }): Promise<WorkspaceSkillsState> => {
      const data = await apiFetch<Partial<WorkspaceSkillsState> & { config: WorkspaceSkillsConfig }>(`/api/skills/workspace/${encodeURIComponent(wsId!)}`, { signal });
      return { config: data.config, resolvedSkills: data.resolvedSkills ?? [], installedSkills: data.installedSkills ?? [] };
    },
    enabled: !!wsId,
  });
}

export interface AssignWorkspaceSkillsInput {
  workspaceId: string;
  expectedRevision?: number;
  /** Single picks. */
  enabledSkills: string[];
  enabledAgents: string[];
  /** Categories the workspace subscribes to: only the ones the user turned on. */
  enabledCategories?: string[];
  /** Skills switched off inside a category that is on. */
  disabledSkills?: string[];
}

export function useAssignWorkspaceSkills() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ workspaceId, expectedRevision, ...selection }: AssignWorkspaceSkillsInput) =>
      apiFetch<{ success: boolean; config: WorkspaceSkillsConfig }>(`/api/skills/workspace/${encodeURIComponent(workspaceId)}/assign`, {
        method: 'POST',
        body: JSON.stringify({ ...selection, expectedRevision }),
      }),
    // Returned so the mutation settles only after the saved selection is read back: nothing shows the old one meanwhile.
    onSuccess: (_data, variables) => Promise.all([
      queryClient.invalidateQueries({ queryKey: ['workspace-skills', variables.workspaceId] }),
      queryClient.invalidateQueries({ queryKey: ['skills'] }),
    ]),
  });
}

/** Copies one skill a tool ships into My library, so it can be turned on for every tool. 409 when the id is already there. */
export function useImportHarnessSkill() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ harness, id }: { harness: string; id: string }) =>
      apiFetch<{ skill: SkillItem }>('/api/skills/import', {
        method: 'POST',
        body: JSON.stringify({ harness, id }),
      }),
    onSuccess: () => Promise.all([
      queryClient.invalidateQueries({ queryKey: ['skills'] }),
      queryClient.invalidateQueries({ queryKey: ['skill-categories'] }),
      queryClient.invalidateQueries({ queryKey: ['workspace-skills'] }),
    ]),
  });
}
