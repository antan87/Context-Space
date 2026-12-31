import { apiFetch } from '../api/client.js';
import type { WorkspaceNeeds } from '../../../../src/shared/plan.js';
export type { WorkspaceNeeds } from '../../../../src/shared/plan.js';

export const needsYouKey = (ids: readonly string[], asked = '') => ['needs-you', ids.join(','), asked] as const;

/** Fetches what needs the developer in the named workspaces (batched at the server's 100-workspace cap). */
export async function fetchNeedsYou(ids: readonly string[], signal?: AbortSignal): Promise<{ workspaces: WorkspaceNeeds[] }> {
  const workspaces: WorkspaceNeeds[] = [];
  for (let i = 0; i < ids.length; i += 100) {
    const batch = encodeURIComponent(ids.slice(i, i + 100).join(','));
    const result = await apiFetch<{ workspaces: WorkspaceNeeds[] }>(`/api/needs-you?workspaces=${batch}`, { signal });
    workspaces.push(...result.workspaces);
  }
  return { workspaces };
}
