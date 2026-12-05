import { apiFetch } from '../../lib/api/client.js';
import type { DocumentCatalogItem } from './documentsCatalog.js';

export interface DocumentLocation {
  path: string;
  repo?: string;
}

export type DocumentRow = DocumentCatalogItem & { repo?: string; exact?: boolean };
export type RepositoryDocumentRow = DocumentRow & { repo: string; repoPath: string };

export interface RepositorySearchResult {
  items: RepositoryDocumentRow[];
  truncated?: boolean;
  incomplete?: boolean;
}

export const recentRepositoryDocumentsKey = (workspaceId: string | null) => ['workspace-files', workspaceId, 'repo-recent'] as const;

export function recentRepositoryDocuments(workspaceId: string, active: boolean) {
  return {
    queryKey: recentRepositoryDocumentsKey(workspaceId),
    queryFn: ({ signal }: { signal: AbortSignal }) => apiFetch<RepositorySearchResult>(
      `/api/workspace/${encodeURIComponent(workspaceId)}/documents/repo-recent`,
      { signal },
    ),
    enabled: active,
    staleTime: 60_000,
    refetchOnWindowFocus: active ? 'always' as const : false,
    refetchInterval: active ? 3 * 60_000 : false as const,
    retry: false as const,
  };
}

export function repositoryDocumentSearch(workspaceId: string, term: string) {
  return {
    queryKey: ['workspace-files', workspaceId, 'repo-search', term] as const,
    queryFn: ({ signal }: { signal: AbortSignal }) => apiFetch<RepositorySearchResult>(
      `/api/workspace/${encodeURIComponent(workspaceId)}/documents/repo-search?q=${encodeURIComponent(term)}`,
      { signal },
    ),
    retry: false as const,
  };
}

export function sameDocument(left: DocumentLocation, right: DocumentLocation | null) {
  return left.path === right?.path && left.repo === right.repo;
}

export function documentRowKey({ repo, path }: DocumentLocation) {
  return JSON.stringify([repo ?? null, path]);
}

export type RepositorySearchStatus = 'searching' | 'incomplete' | 'complete';

export function repositorySearchState(currentQuery: boolean, failed: boolean, result?: RepositorySearchResult): RepositorySearchStatus {
  if (!currentQuery) return 'searching';
  if (failed || result?.incomplete) return 'incomplete';
  return result ? 'complete' : 'searching';
}
