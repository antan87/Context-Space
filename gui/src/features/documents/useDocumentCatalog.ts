import { useEffect, useMemo } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { apiFetch } from '../../lib/api/client.js';
import { artifactTitle } from './artifactFiles.js';
import { cleanDocumentCatalog, documentCatalogKey, type DocumentCatalog } from './documentsCatalog.js';
import { recentRepositoryDocuments, repositoryDocumentSearch, repositorySearchState } from './repositoryDocuments.js';

/** The workspace's documents, the ones that changed lately in its repositories, and what a search finds there. */
export function useDocumentCatalog({ workspaceId, workspaceName, active, listening, searchTerm, debouncedTerm }: {
  workspaceId: string;
  workspaceName?: string;
  active: boolean;
  /** On screen, in a window that is visible: only then is the server asked again. */
  listening: boolean;
  searchTerm: string;
  debouncedTerm: string;
}) {
  const queryClient = useQueryClient();

  // Refetch on browser window regain focus when active.
  useEffect(() => {
    if (!listening || typeof window === 'undefined') return;
    const onFocus = () => {
      void queryClient.invalidateQueries({ queryKey: documentCatalogKey(workspaceId) });
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [listening, queryClient, workspaceId]);

  const catalogQuery = useQuery<DocumentCatalog, Error>({
    queryKey: documentCatalogKey(workspaceId),
    queryFn: async ({ signal }) => {
      const raw = await apiFetch<unknown>(`/api/workspace/${encodeURIComponent(workspaceId)}/documents/catalog`, { signal });
      return cleanDocumentCatalog(raw);
    },
    enabled: Boolean(workspaceId) && active,
    staleTime: 60_000,
    refetchOnWindowFocus: listening ? 'always' : false,
    refetchInterval: listening ? 3 * 60_000 : false,
    retry: false,
  });

  const currentRepoSearch = searchTerm.length > 0 && searchTerm === debouncedTerm;
  const repoSearch = useQuery({
    ...repositoryDocumentSearch(workspaceId, debouncedTerm),
    enabled: listening && currentRepoSearch,
  });
  const repoSearchData = currentRepoSearch ? repoSearch.data : undefined;
  const repoSearchStatus = repositorySearchState(currentRepoSearch, repoSearch.isError, repoSearchData);
  const repoRecent = useQuery(recentRepositoryDocuments(workspaceId, listening));
  const catalog = catalogQuery.data;
  const claudeItem = catalog?.items.find(item => item.path.toLowerCase() === 'claude.md');
  const agentsItem = catalog?.items.find(item => item.path.toLowerCase() === 'agents.md');
  const itemByPath = useMemo(() => new Map(catalog?.items.map(item => [item.path, {
    ...item, title: artifactTitle(item.path, item.title, [workspaceId, workspaceName]),
  }])), [catalog, workspaceId, workspaceName]);

  return { catalogQuery, catalog, itemByPath, claudeItem, agentsItem, repoSearchData, repoSearchStatus, repoRecentData: repoRecent.data };
}
