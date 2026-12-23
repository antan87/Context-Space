import { useCallback, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { DocumentPreviewData } from '../work-guidance/DocumentPreview.js';
import { isEditableKind, withCatalogFolder, withCatalogItem, type CatalogEntry } from './catalogCache.js';
import type { DocumentMoveResult, DocumentSaveResult, DocumentUploadResult } from './documentMutations.js';
import { documentCatalogKey, documentPreviewKey, type DocumentCatalog, type DocumentCatalogItem } from './documentsCatalog.js';

/**
 * Shows a save, an upload, a move or a new folder at once, before the server lists the documents again. Also
 * keeps the warnings about an author that could not be written.
 */
export function useCatalogUpdates(workspaceId: string) {
  const queryClient = useQueryClient();
  const [authorWarnings, setAuthorWarnings] = useState<string[]>([]);

  const refreshCatalog = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: documentCatalogKey(workspaceId) });
  }, [queryClient, workspaceId]);

  const changeCatalog = useCallback((change: (catalog: DocumentCatalog) => DocumentCatalog) => {
    queryClient.setQueryData<DocumentCatalog>(documentCatalogKey(workspaceId), (catalog) => catalog && change(catalog));
  }, [queryClient, workspaceId]);

  const recordEntry = useCallback((entry: Omit<CatalogEntry, 'authorResolved'>, warning?: string, replacedPath?: string) => {
    changeCatalog((catalog) => withCatalogItem(catalog, { ...entry, authorResolved: true }, replacedPath));
    if (warning) setAuthorWarnings((prev) => (prev.includes(warning) ? prev : [...prev, warning]));
  }, [changeCatalog]);

  const recordSaved = useCallback((saved: DocumentSaveResult) => {
    queryClient.setQueryData<DocumentPreviewData>(documentPreviewKey(workspaceId, saved.name), {
      name: saved.name,
      kind: saved.kind,
      size: saved.size,
      modifiedAt: saved.modifiedAt,
      revision: saved.revision,
      content: saved.content,
      ...(saved.author ? { author: saved.author } : {}),
      ...(saved.updatedBy ? { updatedBy: saved.updatedBy } : {}),
      editable: true,
    });
    recordEntry({
      path: saved.name,
      kind: saved.kind,
      size: saved.size,
      modifiedAt: saved.modifiedAt,
      author: saved.author,
      updatedBy: saved.updatedBy,
      editable: true,
    }, saved.authorWarning);
    refreshCatalog();
  }, [queryClient, workspaceId, recordEntry, refreshCatalog]);

  /** Does not ask the server for the list: an upload of many files does that once, at its end. */
  const recordUploaded = useCallback((uploaded: DocumentUploadResult) => {
    queryClient.removeQueries({ queryKey: documentPreviewKey(workspaceId, uploaded.name) });
    recordEntry({
      path: uploaded.name,
      kind: uploaded.kind,
      size: uploaded.size,
      modifiedAt: uploaded.modifiedAt,
      author: uploaded.author,
      updatedBy: uploaded.updatedBy,
      editable: isEditableKind(uploaded.kind),
    }, uploaded.authorWarning);
  }, [queryClient, workspaceId, recordEntry]);

  /** `previous` is the listed document that moved; without it only its cached text and the list are refreshed. */
  const recordMoved = useCallback((moved: DocumentMoveResult, previous?: DocumentCatalogItem) => {
    queryClient.removeQueries({ queryKey: documentPreviewKey(workspaceId, moved.from) });
    queryClient.removeQueries({ queryKey: documentPreviewKey(workspaceId, moved.to) });
    if (previous) {
      recordEntry({ ...previous, path: moved.to, author: moved.author, updatedBy: moved.updatedBy }, moved.authorWarning, moved.from);
    } else if (moved.authorWarning) {
      const warning = moved.authorWarning;
      setAuthorWarnings((prev) => (prev.includes(warning) ? prev : [...prev, warning]));
    }
    refreshCatalog();
  }, [queryClient, workspaceId, recordEntry, refreshCatalog]);

  const recordFolder = useCallback((folder: string) => {
    changeCatalog((catalog) => withCatalogFolder(catalog, folder));
    refreshCatalog();
  }, [changeCatalog, refreshCatalog]);

  const clearAuthorWarnings = useCallback(() => setAuthorWarnings([]), []);

  return { authorWarnings, clearAuthorWarnings, refreshCatalog, recordSaved, recordUploaded, recordMoved, recordFolder };
}

export type CatalogUpdates = ReturnType<typeof useCatalogUpdates>;
