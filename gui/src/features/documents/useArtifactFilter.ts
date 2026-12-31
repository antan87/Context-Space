import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import type { WorkspaceDocumentDraftSnapshot } from './documentMutations.js';
import { normalizeCatalogPath } from './documentsCatalog.js';
import { isElementVisible } from './elementFocus.js';

/** What was pressed to show a folder: focus goes to its first card, or back to the row of filters. */
export type FolderStep = 'card' | 'crumb';

/** Which artifacts the list shows: one folder or repository, a search, and with or without evidence. */
export function useArtifactFilter({ active, seed, listRef, crumbsRef }: {
  active: boolean;
  seed: WorkspaceDocumentDraftSnapshot | null;
  listRef: RefObject<HTMLElement | null>;
  crumbsRef: RefObject<HTMLElement | null>;
}) {
  const [folder, setFolder] = useState(() => seed?.folder ?? '');
  const [folderNavSeq, setFolderNavSeq] = useState(0);
  const [query, setQuery] = useState(() => seed?.query ?? '');
  const searchTerm = query.trim();
  const isSearching = searchTerm.length > 0;
  const [debouncedTerm, setDebouncedTerm] = useState('');
  const [showAi, setShowAi] = useState<boolean | undefined>(() => seed?.opener?.section === 'ai' ? true : undefined);
  const [showEvidence, setShowEvidence] = useState(() => seed?.showEvidence ?? false);
  const [showParts, setShowParts] = useState(() => seed?.showParts ?? false);
  const [repoFilter, setRepoFilter] = useState<string>();
  const pendingFolderFocusRef = useRef<FolderStep | null>(null);

  useEffect(() => {
    if (!active || !searchTerm) return;
    const timeout = setTimeout(() => setDebouncedTerm(searchTerm), 250);
    return () => clearTimeout(timeout);
  }, [active, searchTerm]);

  const changeQuery = useCallback((nextQuery: string) => {
    setQuery(nextQuery);
    setShowAi(undefined);
    if (nextQuery.trim() !== searchTerm) setDebouncedTerm('');
  }, [searchTerm]);

  const dropQuery = useCallback(() => {
    setQuery('');
    setDebouncedTerm('');
  }, []);

  const showAllRepos = useCallback(() => setRepoFilter(undefined), []);

  const showFolder = useCallback((nextFolder: string, via: FolderStep) => {
    const normalized = normalizeCatalogPath(nextFolder);
    pendingFolderFocusRef.current = via;
    setFolder(normalized);
    setRepoFilter(undefined);
    setFolderNavSeq((n) => n + 1);
    setShowEvidence(false);
    dropQuery();
    if (listRef.current) listRef.current.scrollTop = 0;
  }, [dropQuery, listRef]);

  const showRepo = useCallback((repo: string) => {
    showFolder('', 'crumb');
    setRepoFilter(repo);
  }, [showFolder]);

  /** Makes the list hold a document that was just written, without moving focus to the list. */
  const showFolderOf = useCallback((path: string) => {
    const slash = path.lastIndexOf('/');
    const docFolder = slash < 0 ? '' : path.slice(0, slash);
    if (docFolder !== folder) {
      setFolder(docFolder);
      setShowEvidence(false);
    }
    dropQuery();
    setRepoFilter(undefined);
  }, [dropQuery, folder]);

  // Move focus into the folder view after stepping into a folder card or breadcrumb.
  useLayoutEffect(() => {
    const via = pendingFolderFocusRef.current;
    if (!via || !active) return;
    pendingFolderFocusRef.current = null;
    if (via === 'card') {
      const firstControl = listRef.current?.querySelector<HTMLElement>('button:not([disabled])');
      if (firstControl) {
        firstControl.focus({ preventScroll: true });
        return;
      }
      const crumbButtons = crumbsRef.current?.querySelectorAll<HTMLElement>('button:not([disabled])');
      const lastCrumb = crumbButtons?.[crumbButtons.length - 1];
      lastCrumb?.focus({ preventScroll: true });
    } else if (via === 'crumb') {
      const crumbButtons = crumbsRef.current?.querySelectorAll<HTMLElement>('button:not([disabled])');
      const lastCrumb = crumbButtons?.[crumbButtons.length - 1];
      if (isElementVisible(lastCrumb ?? null)) {
        lastCrumb!.focus({ preventScroll: true });
      }
    }
  }, [folder, folderNavSeq, active, listRef, crumbsRef]);

  return {
    folder, setFolder, folderNavSeq, query, searchTerm, isSearching, debouncedTerm,
    showAi, setShowAi, showEvidence, setShowEvidence, showParts, setShowParts, repoFilter,
    changeQuery, dropQuery, showAllRepos, showFolder, showRepo, showFolderOf,
  };
}

export type ArtifactFilter = ReturnType<typeof useArtifactFilter>;
