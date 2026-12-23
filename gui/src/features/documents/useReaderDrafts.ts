import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import {
  getDocumentDraftSync,
  type DocumentDraftSync,
  type ReaderDocumentDraftState,
  type WorkspaceDocumentDraftSnapshot,
} from './documentMutations.js';

type ReaderDrafts = Record<string, ReaderDocumentDraftState>;

function withoutDraft(drafts: ReaderDrafts, path: string): ReaderDrafts {
  if (!(path in drafts)) return drafts;
  const next = { ...drafts };
  delete next[path];
  return next;
}

/** The unsaved text of this workspace's documents, by path. Nothing may be edited until the stored drafts are read. */
export function useReaderDrafts({ workspaceId, workspaceKey, active, readOnly, seed }: {
  workspaceId: string;
  workspaceKey: string;
  active: boolean;
  readOnly: boolean;
  seed: WorkspaceDocumentDraftSnapshot | null;
}) {
  const draftSync = useMemo(() => getDocumentDraftSync(workspaceId, workspaceKey), [workspaceId, workspaceKey]);
  const [readerDrafts, setReaderDrafts] = useState<ReaderDrafts>(() => seed?.readerDrafts ?? {});
  const [loaded, setLoaded] = useState(false);
  const draftsReady = readOnly || loaded;

  useEffect(() => {
    if (!active || readOnly || draftsReady || !workspaceId) return;
    const request = new AbortController();
    const timeout = setTimeout(() => request.abort(), 4_000);
    let current = true;
    void draftSync.load(request.signal).then((recovered) => {
      if (current) setReaderDrafts((existing) => {
        const merged = { ...existing, ...recovered };
        for (const [name, draft] of Object.entries(existing)) {
          if (draft.dirty) merged[name] = draft;
        }
        return merged;
      });
    }).catch(() => {
      // The document itself can still be edited, and autosave reports any write failure.
    }).finally(() => {
      clearTimeout(timeout);
      if (current) setLoaded(true);
    });
    return () => {
      current = false;
      clearTimeout(timeout);
      request.abort();
    };
  }, [active, draftSync, draftsReady, readOnly, workspaceId]);

  useEffect(() => {
    if (readOnly) return;
    const flushWhenHidden = () => {
      if (document.visibilityState === 'hidden') draftSync.flushAll();
    };
    window.addEventListener('pagehide', draftSync.flushAll);
    document.addEventListener('visibilitychange', flushWhenHidden);
    return () => {
      window.removeEventListener('pagehide', draftSync.flushAll);
      document.removeEventListener('visibilitychange', flushWhenHidden);
      draftSync.flushAll();
    };
  }, [draftSync, readOnly]);

  const dropDraft = useCallback((path: string) => setReaderDrafts((prev) => withoutDraft(prev, path)), []);
  const dropSavedDraft = useCallback((path: string) => {
    setReaderDrafts((prev) => (prev[path]?.dirty ? prev : withoutDraft(prev, path)));
  }, []);

  const observeDraft = useCallback((path: string, state: ReaderDocumentDraftState) => {
    draftSync.observe(path, state);
    setReaderDrafts((prev) => {
      if (!state.editing && !state.dirty) return withoutDraft(prev, path);
      const cur = prev[path];
      if (
        cur
        && cur.editing === state.editing
        && cur.dirty === state.dirty
        && cur.draft === state.draft
        && cur.baseContent === state.baseContent
        && cur.baseRevision === state.baseRevision
        && cur.baseModifiedAt === state.baseModifiedAt
      ) {
        return prev;
      }
      return { ...prev, [path]: { ...cur, ...state } };
    });
  }, [draftSync]);

  return { draftSync, readerDrafts, draftsReady, dropDraft, dropSavedDraft, observeDraft };
}

export function useDraftStorageError(draftSync: DocumentDraftSync, path: string | null) {
  return useSyncExternalStore(draftSync.subscribe, () => draftSync.errorFor(path));
}
