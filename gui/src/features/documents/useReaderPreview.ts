import { useEffect, useMemo, useRef } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { apiFetch } from '../../lib/api/client.js';
import type { DocumentPreviewData } from '../work-guidance/DocumentPreview.js';
import { documentPreviewKey, inferKindFromPath, type DocumentCatalogItem, type DocumentCatalogKind } from './documentsCatalog.js';
import { isBinaryKind, readerPreview } from './readerPreview.js';

/** Reads the open document. The AI's instructions are read together with CLAUDE.md, which adds to them. */
export function useReaderPreview({ workspaceId, active, openPath, readerRepo, item, claudeItem }: {
  workspaceId: string;
  active: boolean;
  openPath: string | null;
  readerRepo?: string;
  item: DocumentCatalogItem | null;
  /** Given when the open document is the AI's instructions and there is a CLAUDE.md beside them. */
  claudeItem?: DocumentCatalogItem;
}) {
  const queryClient = useQueryClient();
  const kind: DocumentCatalogKind = item?.kind ?? (openPath ? inferKindFromPath(openPath) : 'text');
  const binary = isBinaryKind(kind);
  const documentsUrl = `/api/workspace/${encodeURIComponent(workspaceId)}/documents`;
  const wanted = active && openPath !== null;

  const query = useQuery<DocumentPreviewData, Error>({
    queryKey: readerRepo
      ? ['documents-repository-preview', workspaceId, readerRepo, openPath]
      : documentPreviewKey(workspaceId, openPath ?? ''),
    queryFn: ({ signal }) =>
      apiFetch<DocumentPreviewData>(
        `${documentsUrl}/preview?name=${encodeURIComponent(openPath!)}${readerRepo ? `&repo=${encodeURIComponent(readerRepo)}` : ''}${binary ? '&meta=1' : ''}`,
        { signal },
      ),
    enabled: wanted,
    staleTime: 30_000,
    retry: false,
  });

  const withClaude = claudeItem !== undefined;
  const claudeQuery = useQuery<DocumentPreviewData, Error>({
    queryKey: ['documents-page-preview', workspaceId, claudeItem?.path, claudeItem?.modifiedAt],
    queryFn: ({ signal }) => apiFetch<DocumentPreviewData>(
      `${documentsUrl}/preview?name=${encodeURIComponent(claudeItem!.path)}`, { signal },
    ),
    enabled: wanted && !binary && withClaude,
    staleTime: 30_000,
    retry: false,
  });

  // Refresh the open preview in place when a catalog refetch sees a newer mtime.
  const prevReaderMetaRef = useRef<{ path: string; modifiedAt: string } | null>(null);
  useEffect(() => {
    if (!wanted || !openPath || !item) {
      prevReaderMetaRef.current = null;
      return;
    }
    const prev = prevReaderMetaRef.current;
    if (prev && prev.path === openPath && prev.modifiedAt !== item.modifiedAt) {
      void queryClient.invalidateQueries({ queryKey: documentPreviewKey(workspaceId, openPath) });
    }
    prevReaderMetaRef.current = { path: openPath, modifiedAt: item.modifiedAt };
  }, [wanted, openPath, item, queryClient, workspaceId]);

  const { data, dataUpdatedAt: updatedAt } = query;
  const { data: claudeData, dataUpdatedAt: claudeUpdatedAt } = claudeQuery;
  const preview = useMemo(() => openPath
    ? readerPreview({
        path: openPath, kind, item, answer: { data, updatedAt },
        claude: withClaude ? { data: claudeData, updatedAt: claudeUpdatedAt } : undefined,
      })
    : null,
  [openPath, kind, item, data, updatedAt, withClaude, claudeData, claudeUpdatedAt]);

  return {
    kind,
    preview,
    query,
    /** The server has answered about this document at least once. */
    answered: wanted && updatedAt > 0,
    /** Both halves of the AI's instructions are wanted, and one has not come yet. */
    halfRead: withClaude && (updatedAt === 0 || claudeUpdatedAt === 0),
    claudeQuery: withClaude ? claudeQuery : undefined,
  };
}

export type ReaderPreview = ReturnType<typeof useReaderPreview>;
