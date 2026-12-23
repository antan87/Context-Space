/** Strategies: ready-made ways to run a workspace. */
import { useQuery } from '@tanstack/react-query';
import type { WorkflowTemplate } from '../../../../src/shared/setup.js';
import { apiFetch } from './client.js';

export function useWorkflowTemplates() {
  return useQuery({
    queryKey: ['workflow-templates'],
    queryFn: async ({ signal }) => {
      const data = await apiFetch<{ templates: WorkflowTemplate[] }>('/api/workflows/templates', { signal });
      return data.templates;
    },
  });
}
