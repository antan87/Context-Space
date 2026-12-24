import { useCallback, useRef, useState } from 'react';
import type { DocumentCardOpener, WorkspaceDocumentDraftSnapshot } from './documentMutations.js';
import { normalizeCatalogPath } from './documentsCatalog.js';
import { sameDocument, type DocumentLocation } from './repositoryDocuments.js';

/** Which document is open, how it is shown, and the card it was opened from. */
export function useOpenReader({ seed, dropDraft, dropSavedDraft }: {
  seed: WorkspaceDocumentDraftSnapshot | null;
  dropDraft: (path: string) => void;
  dropSavedDraft: (path: string) => void;
}) {
  const [openDocument, setOpenDocument] = useState<DocumentLocation | null>(() =>
    seed?.openPath ? { path: seed.openPath } : null,
  );
  const openPath = openDocument?.path ?? null;
  const readerRepo = openDocument?.repo;
  const workspaceOpenPath = readerRepo ? null : openPath;
  const [readerRaw, setReaderRaw] = useState(false);
  const [readerRequest, setReaderRequest] = useState(0);
  const [readerInitialEditing, setReaderInitialEditing] = useState(() =>
    Boolean(seed?.openPath && seed.readerDrafts[seed.openPath]?.editing),
  );
  const readerOpenerRef = useRef<HTMLElement | null>(null);
  const openerIdentityRef = useRef<DocumentCardOpener | null>(seed?.opener ?? null);
  const lastOpenPathRef = useRef<string | null>(seed?.openPath ?? null);

  const openReader = useCallback(
    (
      docPath: string,
      opener: HTMLElement | null,
      options?: { initialEditing?: boolean; repo?: string },
    ) => {
      const normalized = options?.repo ? docPath : normalizeCatalogPath(docPath);
      if (!normalized) return;
      const next = { path: normalized, repo: options?.repo };
      if (sameDocument(next, openDocument)) return;
      if (openDocument === null || (next.repo && opener?.dataset.docRepo === next.repo)) {
        readerOpenerRef.current = opener;
        openerIdentityRef.current = {
          ...next,
          section: opener?.dataset.docCardSection ?? null,
        };
      }
      if (workspaceOpenPath !== null) dropSavedDraft(workspaceOpenPath);
      lastOpenPathRef.current = normalized;
      setReaderRaw(false);
      setReaderInitialEditing(!next.repo && Boolean(options?.initialEditing));
      setOpenDocument(next);
      setReaderRequest((n) => n + 1);
    },
    [openDocument, workspaceOpenPath, dropSavedDraft],
  );

  const closeReader = useCallback(() => {
    if (workspaceOpenPath) dropDraft(workspaceOpenPath);
    setOpenDocument(null);
    setReaderRaw(false);
    setReaderInitialEditing(false);
  }, [workspaceOpenPath, dropDraft]);

  /** Shows the same text at the path it now has. The card it was opened from stays the way back. */
  const followTo = useCallback((path: string) => {
    lastOpenPathRef.current = path;
    setOpenDocument({ path });
    setReaderRequest((n) => n + 1);
  }, []);

  const toggleRaw = useCallback(() => setReaderRaw((prev) => !prev), []);
  const stopInitialEditing = useCallback(() => setReaderInitialEditing(false), []);

  return {
    openDocument, setOpenDocument, openPath, readerRepo, workspaceOpenPath,
    readerRaw, toggleRaw, readerRequest, readerInitialEditing, stopInitialEditing,
    openReader, closeReader, followTo,
    readerOpenerRef, openerIdentityRef, lastOpenPathRef,
  };
}
