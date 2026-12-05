import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type DragEvent, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocation } from 'react-router-dom';
import { ChevronRight, FileImage, FilePlus, Folder, FolderPlus, Search, Upload, X } from 'lucide-react';
import {
  Alert,
  AlertAction,
  AlertDescription,
  AlertTitle,
  Button,
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  IconButton,
  Input,
  KindLabel,
  Pill,
  Spinner,
} from '../../design/index.js';
import type { MarkdownDocumentLinks } from '../../components/ChatMarkdown.js';
import { classifyMarkdownLink } from '../../components/markdownLinks.js';
import { isTypingTarget } from '../../app/typingTarget.js';
import { apiFetch } from '../../lib/api/client.js';
import { useClockTick } from '../../lib/useClockTick.js';
import { usePageVisible } from '../../lib/usePageVisible.js';
import { cn } from '../../lib/utils.js';
import { askCard, type AskLine } from '../board/askText.js';
import { documentFileUrl } from '../board/boardActions.js';
import { agoText } from '../plan/whatsNew.js';
import { useFeedConnected } from '../progress/useScreenFeed.js';
import type { DocumentPreviewData } from '../work-guidance/DocumentPreview.js';
import { DocumentViewer, type DocumentViewerNavigation } from '../work-guidance/DocumentViewer.js';
import { ESCAPE_MESSAGE } from '../work-guidance/previewPolicy.js';
import { isCodeWindowOpen } from '../workspace-shell/codeWindowOpen.js';
import { artifactTitle, handleArtifactListKeys, isAiArtifact } from './artifactFiles.js';
import { ARTIFACTS_LABEL } from '../workspace-shell/destinations.js';
import { DocumentsNavRail, DocumentsNavPopup, AiArtifactGroup } from './DocumentsNavRail.js';
import { NewDocumentDialog, NewFolderDialog } from './NewDocumentDialog.js';
import {
  getWorkspaceDocumentDrafts,
  getDocumentDraftSync,
  isManagedReadOnlyItem,
  moveDocument,
  parseDocumentConflict,
  saveDocument,
  setWorkspaceDocumentDrafts,
  suggestCopyPath,
  suggestNumberedPath,
  uploadDocument,
  validateUploadFile,
  type DocumentCardOpener,
  type DocumentFolderResult,
  type DocumentSaveResult,
  type ReaderDocumentDraftState,
  type WorkspaceDocumentDraftSnapshot,
} from './documentMutations.js';
import {
  buildBreadcrumbs,
  changedLatelyItems,
  childFolders,
  cleanDocumentCatalog,
  directEvidenceSummary,
  documentCatalogKey,
  folderItems,
  formatFolderCounts,
  inferKindFromPath,
  isFolderEvidence,
  kindLabelFor,
  normalizeCatalogPath,
  searchCatalog,
  type DocumentCatalog,
  type DocumentCatalogFolder,
  type DocumentCatalogItem,
  type DocumentCatalogKind,
} from './documentsCatalog.js';

import {
  documentRowKey, repositorySearchState, sameDocument,
  recentRepositoryDocuments,
  repositoryDocumentSearch, type DocumentLocation, type DocumentRow, type RepositoryDocumentRow,
} from './repositoryDocuments.js';

export interface DocumentsPageProps {
  workspaceId: string;
  workspacePath?: string;
  workspaceName?: string;
  active: boolean;
  panelActions?: ReactNode;
  readOnly?: boolean;
  askInCLI?: (context: string | AskLine) => void;
}

const CARD_SURFACE =
  'rounded-card border border-border bg-card text-left transition-all duration-120 hover:border-border-hover hover:shadow-card-hover focus-visible:outline-2 focus-visible:outline-ring focus-visible:-outline-offset-1 cursor-pointer';

function isElementVisible(el: Element | null): el is HTMLElement {
  return Boolean(
    el instanceof HTMLElement
    && el.isConnected
    && !el.closest('[inert], [hidden]')
    && el.getClientRects().length > 0
    && !el.matches(':disabled')
    && el.getAttribute('aria-disabled') !== 'true',
  );
}

function focusGridCard(list: HTMLElement, card: HTMLElement) {
  const view = list.getBoundingClientRect();
  const bounds = card.getBoundingClientRect();
  if (bounds.top < view.top) list.scrollTop += bounds.top - view.top;
  else if (bounds.bottom > view.bottom) list.scrollTop += bounds.bottom - view.bottom;
  card.focus({ preventScroll: true });
}

function hasVisibleOverlay(): boolean {
  return Array.from(
    document.querySelectorAll('[role="dialog"], [role="alertdialog"], [data-slot="menu-popup"], [data-slot="popover-popup"]'),
  ).some(isElementVisible);
}

/** Pure visual page skeleton bars so no text smaller than 12 px ever exists inside the card thumbnail. */
function DocMiniThumbnail({ kind }: { kind: DocumentCatalogKind }) {
  return (
    <div
      aria-hidden="true"
      className="flex h-16 w-20 shrink-0 flex-col justify-between rounded-md border border-border bg-muted/50 p-2"
    >
      <div className="space-y-1.5">
        <div
          className={cn(
            'h-1.5 rounded-full',
            kind === 'html' ? 'w-11 bg-primary/50' : kind === 'pdf' ? 'w-9 bg-destructive/45' : 'w-12 bg-foreground/25',
          )}
        />
        <div className="h-1 w-full rounded-full bg-muted-foreground/25" />
        <div className="h-1 w-4/5 rounded-full bg-muted-foreground/20" />
        <div className="h-1 w-3/5 rounded-full bg-muted-foreground/20" />
      </div>
      <div className="flex items-center justify-between">
        <div className="h-1 w-5 rounded-full bg-muted-foreground/25" />
        <div className="size-1.5 rounded-full bg-border-hover" />
      </div>
    </div>
  );
}

export function DocumentsPage({
  workspaceId,
  workspacePath,
  workspaceName,
  active,
  panelActions,
  readOnly = false,
  askInCLI,
}: DocumentsPageProps) {
  const queryClient = useQueryClient();
  const visible = usePageVisible();
  const listening = Boolean(workspaceId) && active && visible;
  useFeedConnected(workspaceId, listening);
  const clockNow = useClockTick();
  const nowDate = useMemo(() => new Date(clockNow), [clockNow]);

  const workspaceKey = JSON.stringify([workspaceId, workspacePath]);
  const draftSync = useMemo(() => getDocumentDraftSync(workspaceId, workspaceKey), [workspaceId, workspaceKey]);
  const [draftSeed] = useState<WorkspaceDocumentDraftSnapshot | null>(() => getWorkspaceDocumentDrafts(workspaceKey));
  const [stateWorkspaceKey, setStateWorkspaceKey] = useState(workspaceKey);

  const [folder, setFolder] = useState(() => draftSeed?.folder ?? '');
  const [folderNavSeq, setFolderNavSeq] = useState(0);
  const [query, setQuery] = useState(() => draftSeed?.query ?? '');
  const searchTerm = query.trim();
  const isSearching = searchTerm.length > 0;
  const [debouncedTerm, setDebouncedTerm] = useState('');
  const [showAi, setShowAi] = useState(() => Boolean(draftSeed?.opener?.section === 'ai'));
  useEffect(() => {
    if (!active || !searchTerm) return;
    const timeout = setTimeout(() => setDebouncedTerm(searchTerm), 250);
    return () => clearTimeout(timeout);
  }, [active, searchTerm]);

  const [openDocument, setOpenDocument] = useState<DocumentLocation | null>(() =>
    draftSeed?.openPath ? { path: draftSeed.openPath } : null,
  );
  const openPath = openDocument?.path ?? null;
  const readerRepo = openDocument?.repo;
  const workspaceOpenPath = readerRepo ? null : openPath;
  const [readerRaw, setReaderRaw] = useState(false);
  const [readerRequest, setReaderRequest] = useState(0);
  const [readerInitialEditing, setReaderInitialEditing] = useState(() =>
    Boolean(draftSeed?.openPath && draftSeed.readerDrafts[draftSeed.openPath]?.editing),
  );
  const [showEvidence, setShowEvidence] = useState(() => draftSeed?.showEvidence ?? false);
  const [brokenImages, setBrokenImages] = useState<Set<string>>(() => new Set());
  const [showNavRail, setShowNavRail] = useState(true);
  const navToggleFocus = useRef(false);

  const [newDocOpen, setNewDocOpen] = useState(false);
  const [newFolderOpen, setNewFolderOpen] = useState(false);
  const [isDraggingFiles, setIsDraggingFiles] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadErrors, setUploadErrors] = useState<string[]>([]);
  const [uploadConflicts, setUploadConflicts] = useState<
    Array<{ id: string; file: File; folder: string; targetPath: string }>
  >([]);

  const listRef = useRef<HTMLElement>(null);
  const crumbsRef = useRef<HTMLElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const newDocTriggerRef = useRef<HTMLButtonElement>(null);
  const newFolderTriggerRef = useRef<HTMLButtonElement>(null);
  const dragDepthRef = useRef(0);

  const readerOpenerRef = useRef<HTMLElement | null>(null);
  const openerIdentityRef = useRef<DocumentCardOpener | null>(draftSeed?.opener ?? null);
  const lastOpenPathRef = useRef<string | null>(draftSeed?.openPath ?? null);
  const wasReaderOpenRef = useRef(false);
  const closedReaderForSearchRef = useRef(false);
  const pendingFolderFocusRef = useRef<'card' | 'crumb' | null>(null);
  const navigationRef = useRef<DocumentViewerNavigation | null>(null);
  const { key: locationKey, state: locationState } = useLocation();
  const handledListIntent = useRef<string | null>(null);
  const [readerDrafts, setReaderDrafts] = useState<Record<string, ReaderDocumentDraftState>>(() => draftSeed?.readerDrafts ?? {});
  const [loadedDraftKey, setLoadedDraftKey] = useState<string | null>(null);
  const draftsReady = readOnly || loadedDraftKey === workspaceKey;
  const draftStorageError = useSyncExternalStore(draftSync.subscribe, () => draftSync.errorFor(workspaceOpenPath));

  useEffect(() => {
    if (!active || readOnly || draftsReady || !workspaceId || stateWorkspaceKey !== workspaceKey) return;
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
      if (current) setLoadedDraftKey(workspaceKey);
    });
    return () => {
      current = false;
      clearTimeout(timeout);
      request.abort();
    };
  }, [active, draftSync, draftsReady, readOnly, stateWorkspaceKey, workspaceId, workspaceKey]);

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

  // Switch workspace-scoped view state cleanly if workspaceId prop changes without a remount.
  useEffect(() => {
    if (stateWorkspaceKey === workspaceKey) return;
    const restored = getWorkspaceDocumentDrafts(workspaceKey);
    readerOpenerRef.current = null;
    openerIdentityRef.current = restored?.opener ?? null;
    lastOpenPathRef.current = restored?.openPath ?? null;
    wasReaderOpenRef.current = false;
    pendingFolderFocusRef.current = null;
    setReaderDrafts(restored?.readerDrafts ?? {});
    dragDepthRef.current = 0;
    setFolder(restored?.folder ?? '');
    setQuery(restored?.query ?? '');
    setShowAi(restored?.opener?.section === 'ai');
    setDebouncedTerm('');
    setOpenDocument(restored?.openPath ? { path: restored.openPath } : null);
    setReaderRaw(false);
    setReaderInitialEditing(Boolean(restored?.openPath && restored.readerDrafts[restored.openPath]?.editing));
    setShowEvidence(restored?.showEvidence ?? false);
    setShowNavRail(true);
    setBrokenImages(new Set());
    setNewDocOpen(false);
    setNewFolderOpen(false);
    setIsDraggingFiles(false);
    setUploading(false);
    setUploadErrors([]);
    setUploadConflicts([]);
    setStateWorkspaceKey(workspaceKey);
  }, [stateWorkspaceKey, workspaceKey]);

  useEffect(() => {
    if (!active) {
      dragDepthRef.current = 0;
      setIsDraggingFiles(false);
      setNewDocOpen(false);
      setNewFolderOpen(false);
    }
  }, [active]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const clearDrag = () => {
      dragDepthRef.current = 0;
      setIsDraggingFiles(false);
    };
    window.addEventListener('blur', clearDrag);
    return () => window.removeEventListener('blur', clearDrag);
  }, []);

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

  const documentsUrl = `/api/workspace/${encodeURIComponent(workspaceId)}/documents`;
  const currentRepoSearch = isSearching && searchTerm === debouncedTerm;
  const repoSearch = useQuery({
    ...repositoryDocumentSearch(workspaceId, debouncedTerm),
    enabled: listening && stateWorkspaceKey === workspaceKey && currentRepoSearch,
  });
  const repoSearchData = currentRepoSearch ? repoSearch.data : undefined;
  const repoSearchStatus = repositorySearchState(currentRepoSearch, repoSearch.isError, repoSearchData);
  const repoRecent = useQuery(recentRepositoryDocuments(
    workspaceId, listening && stateWorkspaceKey === workspaceKey && folder === '' && !isSearching,
  ));
  const titleRepositoryItem = (item: RepositoryDocumentRow) => ({
    ...item, title: artifactTitle(item.path, item.title, [workspaceId, workspaceName], true),
  });
  const repoResults = (repoSearchData?.items ?? []).map(titleRepositoryItem);
  const repoDocuments = repoResults.filter(item => item.kind !== 'image' && !isAiArtifact(item.path, true));
  const repoPictures = repoResults.filter(item => item.kind === 'image' && !isAiArtifact(item.path, true));
  const recentRepoItems = (repoRecent.data?.items ?? []).map(titleRepositoryItem);
  const recentRepoDocuments = folder === '' ? recentRepoItems.filter(item => !isAiArtifact(item.path, true)) : [];
  const recentRepoIncomplete = folder === '' && repoRecent.data?.incomplete;

  const catalog = useMemo(() => {
    const data = catalogQuery.data;
    if (!data) return undefined;
    return {
      ...data,
      items: data.items.map(item => ({
        ...item, title: artifactTitle(item.path, item.title, [workspaceId, workspaceName]),
      })),
    };
  }, [catalogQuery.data, workspaceId, workspaceName]);
  const itemByPath = useMemo(() => {
    const map = new Map<string, DocumentCatalogItem>();
    for (const item of catalog?.items ?? []) map.set(item.path, item);
    return map;
  }, [catalog?.items]);

  const readerItem = workspaceOpenPath ? itemByPath.get(workspaceOpenPath) ?? null : null;
  const readerKind: DocumentCatalogKind = readerItem?.kind ?? (openPath ? inferKindFromPath(openPath) : 'text');

  const readerPreviewNeedsFetch = Boolean(
    active
    && stateWorkspaceKey === workspaceKey
    && openPath
    && readerKind !== 'image'
    && readerKind !== 'pdf'
    && readerKind !== 'download',
  );
  const readerPreviewQuery = useQuery<DocumentPreviewData, Error>({
    queryKey: readerRepo
      ? ['documents-repository-preview', workspaceId, readerRepo, openPath]
      : ['documents-page-preview', workspaceId, openPath ?? ''],
    queryFn: ({ signal }) =>
      apiFetch<DocumentPreviewData>(
        `${documentsUrl}/preview?name=${encodeURIComponent(openPath!)}${readerRepo ? `&repo=${encodeURIComponent(readerRepo)}` : ''}`,
        { signal },
      ),
    enabled: readerPreviewNeedsFetch,
    staleTime: 30_000,
    retry: false,
  });

  // Refresh the open preview in place when a catalog refetch sees a newer mtime.
  const prevReaderMetaRef = useRef<{ path: string; modifiedAt: string } | null>(null);
  useEffect(() => {
    if (!readerPreviewNeedsFetch || !openPath || !readerItem) {
      prevReaderMetaRef.current = null;
      return;
    }
    const prev = prevReaderMetaRef.current;
    if (prev && prev.path === openPath && prev.modifiedAt !== readerItem.modifiedAt) {
      void queryClient.invalidateQueries({ queryKey: ['documents-page-preview', workspaceId, openPath] });
    }
    prevReaderMetaRef.current = { path: openPath, modifiedAt: readerItem.modifiedAt };
  }, [readerPreviewNeedsFetch, openPath, readerItem, queryClient, workspaceId]);

  const readerPreviewData: DocumentPreviewData | null = useMemo(() => {
    if (!openPath) return null;
    if (readerKind === 'image' || readerKind === 'pdf' || readerKind === 'download') {
      return {
        name: openPath,
        kind: readerKind,
        size: readerItem?.size,
        modifiedAt: readerItem?.modifiedAt,
      };
    }
    return readerPreviewQuery.data ?? null;
  }, [openPath, readerKind, readerItem?.size, readerItem?.modifiedAt, readerPreviewQuery.data]);

  // Keep the active workspace's editor draft across hide and unmount.
  useLayoutEffect(() => {
    if (stateWorkspaceKey !== workspaceKey) return;
    setWorkspaceDocumentDrafts(workspaceKey, {
      folder, query, showEvidence, openPath: workspaceOpenPath, readerDrafts, opener: readerRepo ? null : openerIdentityRef.current,
    });
  }, [stateWorkspaceKey, workspaceKey, folder, query, showEvidence, workspaceOpenPath, readerRepo, readerDrafts]);

  const upsertCatalogItem = useCallback(
    (entry: {
      path: string;
      kind: DocumentCatalogKind;
      size: number;
      modifiedAt: string;
      title?: string;
      excerpt?: string;
      editable?: boolean;
    }, replacedPath?: string) => {
      const normalized = normalizeCatalogPath(entry.path);
      if (!normalized) return;
      const slash = normalized.lastIndexOf('/');
      const itemFolder = slash < 0 ? '' : normalized.slice(0, slash);
      const itemName = slash < 0 ? normalized : normalized.slice(slash + 1);
      const defaultEditable = entry.kind === 'markdown' || entry.kind === 'text' || entry.kind === 'html';
      queryClient.setQueryData<DocumentCatalog>(documentCatalogKey(workspaceId), (prev) => {
        if (!prev) return prev;
        const prevItem = prev.items.find((i) => i.path === normalized);
        const nextItem: DocumentCatalogItem = {
          path: normalized,
          name: itemName,
          folder: itemFolder,
          kind: entry.kind,
          size: entry.size,
          modifiedAt: entry.modifiedAt,
          title: entry.title ?? prevItem?.title ?? itemName.replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' '),
          excerpt: entry.excerpt ?? prevItem?.excerpt ?? '',
          evidence: prevItem?.evidence ?? false,
          editable: entry.editable ?? prevItem?.editable ?? defaultEditable,
          ...(prevItem?.readOnlyReason ? { readOnlyReason: prevItem.readOnlyReason } : {}),
        };
        const remaining = replacedPath ? prev.items.filter(item => item.path !== replacedPath) : prev.items;
        const items = prevItem
          ? remaining.map((i) => (i.path === normalized ? nextItem : i))
          : [...remaining, nextItem];
        const folders = [...prev.folders];
        if (itemFolder) {
          const parts = itemFolder.split('/');
          let acc = '';
          for (const part of parts) {
            const parent = acc;
            acc = acc ? `${acc}/${part}` : part;
            if (!folders.some((f) => f.path === acc)) {
              folders.push({
                path: acc,
                name: part,
                parent,
                evidence: false,
                summary: '',
                folderCount: 0,
                docCount: 0,
                pictureCount: 0,
                evidenceCount: 0,
              });
            }
          }
        }
        return {
          ...prev,
          items,
          folders,
          recent: replacedPath ? prev.recent.map(path => path === replacedPath ? normalized : path) : prev.recent,
        };
      });
    },
    [queryClient, workspaceId],
  );

  const upsertCatalogFolder = useCallback(
    (folderPath: string) => {
      const normalized = normalizeCatalogPath(folderPath);
      if (!normalized) return;
      queryClient.setQueryData<DocumentCatalog>(documentCatalogKey(workspaceId), (prev) => {
        if (!prev) return prev;
        const folders = [...prev.folders];
        const parts = normalized.split('/');
        let acc = '';
        for (const part of parts) {
          const parent = acc;
          acc = acc ? `${acc}/${part}` : part;
          if (!folders.some((f) => f.path === acc)) {
            folders.push({
              path: acc,
              name: part,
              parent,
              evidence: false,
              summary: '',
              folderCount: 0,
              docCount: 0,
              pictureCount: 0,
              evidenceCount: 0,
            });
          }
        }
        return { ...prev, folders };
      });
    },
    [queryClient, workspaceId],
  );

  const seedPreviewCache = useCallback(
    (res: DocumentSaveResult) => {
      queryClient.setQueryData<DocumentPreviewData>(['documents-page-preview', workspaceId, res.name], {
        name: res.name,
        kind: res.kind,
        size: res.size,
        modifiedAt: res.modifiedAt,
        revision: res.revision,
        content: res.content,
        editable: true,
      });
    },
    [queryClient, workspaceId],
  );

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
      if (workspaceOpenPath !== null) {
        setReaderDrafts((prev) => {
          if (!(workspaceOpenPath in prev) || prev[workspaceOpenPath]?.dirty) return prev;
          const next = { ...prev };
          delete next[workspaceOpenPath];
          return next;
        });
      }
      lastOpenPathRef.current = normalized;
      setReaderRaw(false);
      setReaderInitialEditing(!next.repo && Boolean(options?.initialEditing));
      setOpenDocument(next);
      setReaderRequest((n) => n + 1);
    },
    [openDocument, workspaceOpenPath],
  );

  const closeReader = useCallback(() => {
    if (workspaceOpenPath) {
      setReaderDrafts((prev) => {
        if (!(workspaceOpenPath in prev)) return prev;
        const next = { ...prev };
        delete next[workspaceOpenPath];
        return next;
      });
    }
    setOpenDocument(null);
    setReaderRaw(false);
    setReaderInitialEditing(false);
  }, [workspaceOpenPath]);

  const handleNavBack = useCallback(() => (navigationRef.current?.close ?? closeReader)(), [closeReader]);
  useEffect(() => {
    if (!active || !draftsReady || locationState?.artifactsList !== true || handledListIntent.current === locationKey) return;
    handledListIntent.current = locationKey;
    if (openPath) {
      handleNavBack();
      return;
    }
    const list = listRef.current;
    if (!list) return;
    const firstCard = Array.from(list.querySelectorAll('button[data-doc-path]')).find(isElementVisible);
    if (firstCard) focusGridCard(list, firstCard);
    else list.focus({ preventScroll: true });
  }, [active, draftsReady, locationKey, locationState, openPath, handleNavBack]);

  const applyFolderNavigation = useCallback((nextFolder: string, via: 'card' | 'crumb') => {
    const normalized = normalizeCatalogPath(nextFolder);
    pendingFolderFocusRef.current = via;
    setFolder(normalized);
    setFolderNavSeq((n) => n + 1);
    setShowEvidence(false);
    setQuery('');
    setDebouncedTerm('');
    if (listRef.current) listRef.current.scrollTop = 0;
  }, []);

  const afterEdit = useCallback((navigate: () => void) => {
    const guard = navigationRef.current?.leaveEdit;
    if (guard) guard(navigate);
    else navigate();
  }, []);

  const enterFolder = useCallback((nextFolder: string, via: 'card' | 'crumb') => {
    const normalized = normalizeCatalogPath(nextFolder);
    if (normalized === folder && !isSearching && (via === 'crumb' || !openPath)) return;
    afterEdit(() => {
      if (openPath) closeReader();
      applyFolderNavigation(normalized, via);
    });
  }, [folder, isSearching, afterEdit, openPath, closeReader, applyFolderNavigation]);

  const saveCopyFromContent = useCallback(
    async (basePath: string, content: string): Promise<DocumentSaveResult> => {
      const existing = new Set((catalog?.items ?? []).map((i) => i.path));
      let candidate = suggestCopyPath(basePath, existing);
      for (let attempt = 0; attempt < 10; attempt += 1) {
        try {
          const saved = await saveDocument(workspaceId, {
            name: candidate,
            content,
            createOnly: true,
          });
          seedPreviewCache(saved);
          upsertCatalogItem({
            path: saved.name,
            kind: saved.kind,
            size: saved.size,
            modifiedAt: saved.modifiedAt,
            editable: true,
          });
          void queryClient.invalidateQueries({ queryKey: documentCatalogKey(workspaceId) });
          return saved;
        } catch (error) {
          const parsed = parseDocumentConflict(error);
          if (parsed?.code === 'ALREADY_EXISTS') {
            existing.add(candidate);
            candidate = suggestCopyPath(basePath, existing);
            continue;
          }
          throw error;
        }
      }
      throw new Error('Could not find an available copy filename.');
    },
    [catalog?.items, workspaceId, seedPreviewCache, upsertCatalogItem, queryClient],
  );

  const requestOpenNewDoc = useCallback(() => afterEdit(() => setNewDocOpen(true)), [afterEdit]);
  const requestOpenNewFolder = useCallback(() => afterEdit(() => setNewFolderOpen(true)), [afterEdit]);

  const clearSearch = useCallback(() => {
    setQuery('');
    setDebouncedTerm('');
    searchRef.current?.focus();
  }, []);

  const handleSearchChange = (nextQuery: string) => {
    setQuery(nextQuery);
    if (nextQuery.trim() !== searchTerm) setDebouncedTerm('');
    if (!nextQuery.trim() || openPath === null || readerInitialEditing || (workspaceOpenPath && readerDrafts[workspaceOpenPath]?.editing)) return;
    const rail = overlayRef.current?.querySelector('[data-documents-nav-rail]') ?? null;
    if (isElementVisible(rail)) return;
    closedReaderForSearchRef.current = true;
    closeReader();
  };

  const handleDocumentCreated = useCallback(
    (saved: DocumentSaveResult) => {
      seedPreviewCache(saved);
      upsertCatalogItem({
        path: saved.name,
        kind: saved.kind,
        size: saved.size,
        modifiedAt: saved.modifiedAt,
        editable: true,
      });
      void queryClient.invalidateQueries({ queryKey: documentCatalogKey(workspaceId) });

      const slash = saved.name.lastIndexOf('/');
      const docFolder = slash < 0 ? '' : saved.name.slice(0, slash);
      if (docFolder !== folder) {
        setFolder(docFolder);
        setShowEvidence(false);
      }
      setQuery('');
      setDebouncedTerm('');

      openReader(saved.name, null, { initialEditing: true });
    },
    [seedPreviewCache, upsertCatalogItem, queryClient, workspaceId, folder, openReader],
  );

  const handleFolderCreated = useCallback(
    (created: DocumentFolderResult) => {
      upsertCatalogFolder(created.folder);
      void queryClient.invalidateQueries({ queryKey: documentCatalogKey(workspaceId) });
    },
    [upsertCatalogFolder, queryClient, workspaceId],
  );

  const processUploadFiles = useCallback(
    async (files: FileList | File[]) => {
      const list = Array.from(files);
      if (list.length === 0 || readOnly) return;
      setUploading(true);
      const nextErrors: string[] = [];
      const nextConflicts: Array<{ id: string; file: File; folder: string; targetPath: string }> = [];
      let uploadedAny = false;

      for (const file of list) {
        const checked = validateUploadFile(file);
        if (!checked.ok) {
          nextErrors.push(checked.error);
          continue;
        }
        try {
          const uploaded = await uploadDocument(workspaceId, {
            file,
            folder,
            createOnly: true,
          });
          uploadedAny = true;
          upsertCatalogItem({
            path: uploaded.name,
            kind: uploaded.kind,
            size: uploaded.size,
            modifiedAt: uploaded.modifiedAt,
            editable: uploaded.kind === 'markdown' || uploaded.kind === 'text' || uploaded.kind === 'html',
          });
        } catch (error) {
          const parsed = parseDocumentConflict(error);
          if (parsed?.code === 'ALREADY_EXISTS') {
            const targetPath = folder ? `${folder}/${checked.fileName}` : checked.fileName;
            nextConflicts.push({
              id: `${targetPath}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
              file,
              folder,
              targetPath,
            });
          } else {
            nextErrors.push(`${file.name}: ${error instanceof Error ? error.message : 'Upload failed.'}`);
          }
        }
      }

      if (uploadedAny) {
        void queryClient.invalidateQueries({ queryKey: documentCatalogKey(workspaceId) });
      }
      if (nextErrors.length > 0) {
        setUploadErrors((prev) => [...prev, ...nextErrors]);
      }
      if (nextConflicts.length > 0) {
        setUploadConflicts((prev) => [...prev, ...nextConflicts]);
      }
      setUploading(false);
    },
    [readOnly, workspaceId, folder, upsertCatalogItem, queryClient],
  );

  const handleKeepBothUpload = useCallback(
    async (entry: { id: string; file: File; folder: string; targetPath: string }) => {
      setUploading(true);
      const existing = new Set((catalog?.items ?? []).map((i) => i.path));
      let candidatePath = suggestNumberedPath(entry.targetPath, existing);
      try {
        for (let attempt = 0; attempt < 10; attempt += 1) {
          const nextName = candidatePath.includes('/')
            ? candidatePath.slice(candidatePath.lastIndexOf('/') + 1)
            : candidatePath;
          try {
            const uploaded = await uploadDocument(workspaceId, {
              file: entry.file,
              folder: entry.folder,
              name: nextName,
              createOnly: true,
            });
            upsertCatalogItem({
              path: uploaded.name,
              kind: uploaded.kind,
              size: uploaded.size,
              modifiedAt: uploaded.modifiedAt,
              editable: uploaded.kind === 'markdown' || uploaded.kind === 'text' || uploaded.kind === 'html',
            });
            void queryClient.invalidateQueries({ queryKey: documentCatalogKey(workspaceId) });
            setUploadConflicts((prev) => prev.filter((item) => item.id !== entry.id));
            return;
          } catch (error) {
            const parsed = parseDocumentConflict(error);
            if (parsed?.code === 'ALREADY_EXISTS') {
              existing.add(candidatePath);
              candidatePath = suggestNumberedPath(entry.targetPath, existing);
              continue;
            }
            setUploadErrors((prev) => [
              ...prev,
              `${entry.file.name}: ${error instanceof Error ? error.message : 'Upload failed.'}`,
            ]);
            setUploadConflicts((prev) => prev.filter((item) => item.id !== entry.id));
            return;
          }
        }
        setUploadErrors((prev) => [...prev, `${entry.file.name}: Could not find an available filename.`]);
        setUploadConflicts((prev) => prev.filter((item) => item.id !== entry.id));
      } finally {
        setUploading(false);
      }
    },
    [catalog?.items, workspaceId, upsertCatalogItem, queryClient],
  );

  const handleReaderSave = useCallback(
    async (docPath: string, content: string, options?: { expectedRevision?: string; createOnly?: boolean }) => {
      const saved = await saveDocument(workspaceId, {
        name: docPath,
        content,
        ...options,
      });
      seedPreviewCache(saved);
      upsertCatalogItem({
        path: saved.name,
        kind: saved.kind,
        size: saved.size,
        modifiedAt: saved.modifiedAt,
        editable: true,
      });
      void queryClient.invalidateQueries({ queryKey: documentCatalogKey(workspaceId) });
      return saved;
    },
    [workspaceId, seedPreviewCache, upsertCatalogItem, queryClient],
  );

  const handleReaderSaveAsCopy = useCallback(
    async (basePath: string, content: string) => {
      const saved = await saveCopyFromContent(basePath, content);
      return () => {
        setReaderInitialEditing(false);
        lastOpenPathRef.current = saved.name;
        setOpenDocument({ path: saved.name });
        setReaderRequest((n) => n + 1);
      };
    },
    [saveCopyFromContent],
  );

  const handleReaderMove = useCallback(
    async (fromPath: string, toPath: string) => {
      const res = await moveDocument(workspaceId, fromPath, toPath);
      if (res.from === res.to) return;
      setReaderDrafts((prev) => {
        if (!(res.from in prev)) return prev;
        const next = { ...prev };
        delete next[res.from];
        return next;
      });
      queryClient.removeQueries({ queryKey: ['documents-page-preview', workspaceId, res.from] });
      if (workspaceOpenPath === res.from && isAiArtifact(res.to)) {
        const previous = itemByPath.get(res.from);
        if (previous) upsertCatalogItem({ ...previous, path: res.to }, res.from);
        const destinationFolder = res.to.split('/').slice(0, -1).join('/');
        if (folder && folder !== destinationFolder) setFolder(destinationFolder);
        if (openerIdentityRef.current?.path === res.from) {
          readerOpenerRef.current = null;
          openerIdentityRef.current = { path: res.to, section: 'ai' };
        }
      }
      void queryClient.invalidateQueries({ queryKey: documentCatalogKey(workspaceId) });
      void queryClient.invalidateQueries({ queryKey: ['documents-page-preview', workspaceId, res.to] });
      if (workspaceOpenPath === res.from) {
        lastOpenPathRef.current = res.to;
        setOpenDocument({ path: res.to });
        setReaderRequest((n) => n + 1);
      }
    },
    [workspaceId, queryClient, workspaceOpenPath, itemByPath, upsertCatalogItem, folder],
  );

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
  }, [folder, folderNavSeq, active]);

  const toggleNavRail = useCallback((show: boolean) => {
    navToggleFocus.current = true;
    setShowNavRail(show);
  }, []);

  useLayoutEffect(() => {
    if (!active || !navToggleFocus.current) return;
    navToggleFocus.current = false;
    const label = showNavRail ? 'Hide artifact navigation' : 'Show artifact navigation';
    const target = overlayRef.current?.querySelector(`button[aria-label="${label}"]`) ?? null;
    if (isElementVisible(target)) target.focus({ preventScroll: true });
  }, [active, showNavRail]);

  const prevReaderFocusRef = useRef({
    active,
    openPath,
    readerRequest,
    folderNavSeq,
    draftsReady,
  });

  // Move focus into the reader when it opens, and restore focus to the opener when it closes.
  useLayoutEffect(() => {
    const prev = prevReaderFocusRef.current;
    prevReaderFocusRef.current = { active, openPath, readerRequest, folderNavSeq, draftsReady };

    if (!active) {
      wasReaderOpenRef.current = false;
      closedReaderForSearchRef.current = false;
      return;
    }

    if (openPath !== null) {
      wasReaderOpenRef.current = true;
      const shouldFocusReader =
        (prev.active && prev.openPath === null)
        || prev.readerRequest !== readerRequest
        || (!prev.draftsReady && draftsReady);
      if (!shouldFocusReader) return;

      const wantsEditFocus = !readerRepo && (readerInitialEditing || Boolean(readerDrafts[openPath]?.editing));
      const findFocusTarget = () => {
        if (readerRepo) return overlayRef.current?.querySelector<HTMLElement>('[data-reader-title]') ?? null;
        if (wantsEditFocus) {
          const textarea = overlayRef.current?.querySelector<HTMLElement>('textarea');
          if (textarea) return textarea;
        }
        return Array.from(overlayRef.current?.querySelectorAll('button[aria-label="Close document"]') ?? []).find(isElementVisible) ?? null;
      };

      const target = findFocusTarget();
      if (target && (!wantsEditFocus || target.tagName === 'TEXTAREA')) {
        target.focus({ preventScroll: true });
      } else {
        const frame = requestAnimationFrame(() => {
          findFocusTarget()?.focus({ preventScroll: true });
        });
        return () => cancelAnimationFrame(frame);
      }
      return;
    }

    const shouldRestoreFocus = wasReaderOpenRef.current && prev.active && prev.openPath !== null;
    const closedForSearch = closedReaderForSearchRef.current;
    wasReaderOpenRef.current = false;
    closedReaderForSearchRef.current = false;
    if (!shouldRestoreFocus) return;

    const opener = readerOpenerRef.current;
    const identity = openerIdentityRef.current;
    const lastPath = lastOpenPathRef.current;
    readerOpenerRef.current = null;
    openerIdentityRef.current = null;
    lastOpenPathRef.current = null;

    // Keep focus in search or at the folder navigation destination.
    if (closedForSearch || prev.folderNavSeq !== folderNavSeq) return;
    const list = listRef.current;
    if (list) {
      if (isElementVisible(opener) && list.contains(opener)) {
        focusGridCard(list, opener);
        return;
      }
      const findCard = () => {
        const cards = Array.from(list.querySelectorAll<HTMLElement>('button[data-doc-path]')).filter(isElementVisible);
        const sameOrigin = cards.filter(card => card.dataset.docRepo === identity?.repo);
        const exactCard = identity?.section
          ? sameOrigin.find(card => card.dataset.docPath === identity.path && card.dataset.docCardSection === identity.section)
          : undefined;
        return exactCard
          ?? sameOrigin.find(card => card.dataset.docPath === identity?.path)
          ?? sameOrigin.find(card => card.dataset.docPath === lastPath);
      };
      const restoreFallback = () => {
        const firstListBtn = Array.from(list.querySelectorAll<HTMLElement>('button:not([disabled])')).find(isElementVisible);
        (firstListBtn ?? (isElementVisible(searchRef.current) ? searchRef.current : null))?.focus({ preventScroll: true });
      };
      const match = findCard();
      if (match) {
        focusGridCard(list, match);
        return;
      }

      const hiddenAiTarget = [identity?.path, lastPath].some(path =>
        path && isAiArtifact(path, Boolean(identity?.repo))
          && (!folder || (!identity?.repo && path.split('/').slice(0, -1).join('/') === folder)),
      );
      if (!isSearching && hiddenAiTarget && list.querySelector('[data-artifact-fold][aria-expanded="false"]')) {
        setShowAi(true);
        const frame = requestAnimationFrame(() => {
          const revealed = findCard();
          if (revealed) focusGridCard(list, revealed);
          else restoreFallback();
        });
        return () => cancelAnimationFrame(frame);
      }
      restoreFallback();
    } else if (isElementVisible(searchRef.current)) {
      searchRef.current.focus({ preventScroll: true });
    }
  }, [openPath, readerRepo, readerRequest, folderNavSeq, active, readerInitialEditing, readerDrafts, draftsReady, folder, isSearching]);

  // Keyboard shortcuts when DocumentsPage is active.
  useEffect(() => {
    if (!active) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.repeat || event.isComposing) return;
      if (isCodeWindowOpen()) return;
      if (hasVisibleOverlay()) return;

      if (event.key === 'Escape') {
        if (event.defaultPrevented) return;
        if (!openPath && isSearching && !isTypingTarget(event.target)
          && event.target instanceof Node && listRef.current?.contains(event.target)) {
          event.preventDefault();
          clearSearch();
          return;
        }
        if (openPath !== null) {
          const insideReader = event.target instanceof Node && Boolean(overlayRef.current?.contains(event.target));
          if (!insideReader && (isTypingTarget(event.target) || (
            event.target instanceof Element && Boolean(event.target.closest('[data-slash-owner]'))
          ))) return;
          event.preventDefault();
          if (navigationRef.current) {
            navigationRef.current.escape();
          } else {
            closeReader();
          }
          return;
        }
        return;
      }

      if (event.key === '/' && !event.ctrlKey && !event.metaKey && !event.altKey) {
        if (
          event.defaultPrevented
          || openPath !== null
          || isTypingTarget(event.target)
          || (document.activeElement instanceof Element && Boolean(document.activeElement.closest('[data-slash-owner]')))
        ) {
          return;
        }
        event.preventDefault();
        searchRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [active, openPath, closeReader, isSearching, clearSearch]);

  // Escape inside a sandboxed HTML document iframe relays ESCAPE_MESSAGE.
  useEffect(() => {
    if (!active || openPath === null) return;
    const onMessage = (event: MessageEvent) => {
      if (event.data !== ESCAPE_MESSAGE || !event.source) return;
      if (isCodeWindowOpen()) return;
      if (hasVisibleOverlay()) return;
      const frames = overlayRef.current?.querySelectorAll('iframe') ?? [];
      if (Array.from(frames).some((frame) => frame.contentWindow === event.source)) {
        if (navigationRef.current) {
          navigationRef.current.escape();
        } else {
          closeReader();
        }
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [active, openPath, closeReader]);

  const handleReaderDraftStateChange = useCallback(
    (docPath: string, state: ReaderDocumentDraftState) => {
      if (readOnly) return;
      draftSync.observe(docPath, state);
      if (!state.editing && docPath === openPath) {
        setReaderInitialEditing(false);
      }
      setReaderDrafts((prev) => {
        if (!state.editing && !state.dirty) {
          if (!(docPath in prev)) return prev;
          const next = { ...prev };
          delete next[docPath];
          return next;
        }
        const cur = prev[docPath];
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
        return { ...prev, [docPath]: { ...cur, ...state } };
      });
    },
    [draftSync, openPath, readOnly],
  );

  const handleCardClick = useCallback((item: DocumentRow, target: HTMLElement) => {
    if (sameDocument(item, openDocument)) return;
    afterEdit(() => openReader(item.path, target, { repo: item.repo }));
  }, [afterEdit, openReader, openDocument]);

  const markBrokenImage = useCallback((docPath: string) => {
    setBrokenImages((prev) => {
      if (prev.has(docPath)) return prev;
      const next = new Set(prev);
      next.add(docPath);
      return next;
    });
  }, []);

  const makeMarkdownLinks = useCallback(
    (docPath: string): MarkdownDocumentLinks => ({
      workspaceRoot: readerRepo ? undefined : workspacePath,
      documentPath: docPath,
      resolveReferences: !readerRepo,
      fileUrl: (name) => documentFileUrl(workspaceId, name, readerRepo),
      onOpenFile: (linkedPath, _line, opener) => openReader(linkedPath, opener ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null), { repo: readerRepo }),
    }),
    [workspaceId, workspacePath, openReader, readerRepo],
  );

  const breadcrumbs = useMemo(() => buildBreadcrumbs(folder), [folder]);

  const changedLately = useMemo(() => {
    if (!catalog || folder !== '' || isSearching) return [];
    return changedLatelyItems({ ...catalog, items: catalog.items.filter(item => !isAiArtifact(item.path)) }, 4);
  }, [catalog, folder, isSearching]);

  const visibleFolders = useMemo(() => {
    if (!catalog || isSearching) return [];
    return childFolders(catalog, folder, { includeEvidence: false }).filter(entry => {
      const prefix = `${entry.path}/`;
      const items = catalog.items.filter(item => item.path.startsWith(prefix));
      return items.length === 0 || items.some(item => !isAiArtifact(item.path));
    });
  }, [catalog, folder, isSearching]);

  const visibleItems = useMemo(() => {
    if (!catalog || isSearching) return { documents: [] as DocumentCatalogItem[], pictures: [] as DocumentCatalogItem[] };
    const items = folderItems(catalog, folder, { includeEvidence: false });
    return {
      documents: items.documents.filter(item => !isAiArtifact(item.path)),
      pictures: items.pictures.filter(item => !isAiArtifact(item.path)),
    };
  }, [catalog, folder, isSearching]);

  const evidenceSummary = useMemo(() => {
    if (!catalog || isSearching) return { totalCount: 0, folders: [] as DocumentCatalogFolder[], files: [] as DocumentCatalogItem[] };
    return directEvidenceSummary(catalog, folder);
  }, [catalog, folder, isSearching]);

  const searchResults = useMemo(() => {
    if (!catalog || !isSearching) return [];
    return searchCatalog(catalog, query, { includeEvidence: showEvidence });
  }, [catalog, query, isSearching, showEvidence]);

  const searchDocuments = useMemo(() => searchResults.filter((item) => item.kind !== 'image' && !isAiArtifact(item.path)), [searchResults]);
  const searchPictures = useMemo(() => searchResults.filter((item) => item.kind === 'image' && !isAiArtifact(item.path)), [searchResults]);
  const aiFiles = (isSearching ? searchResults : catalog?.items ?? []).filter(item =>
    isAiArtifact(item.path) && (isSearching || !folder || item.folder === folder),
  );
  const aiRepositoryFiles = (isSearching ? repoResults : folder === '' ? recentRepoItems : [])
    .filter(item => isAiArtifact(item.path, true));
  const hasAiFiles = aiFiles.length + aiRepositoryFiles.length > 0;
  const aiExpanded = showAi || (isSearching && hasAiFiles);
  const totalEvidenceInCatalog = useMemo(
    () => (catalog ? catalog.items.filter((item) => item.evidence).length : 0),
    [catalog],
  );

  const renderFolderCard = (entry: DocumentCatalogFolder) => {
    const countsText = formatFolderCounts(entry, { evidence: entry.evidence }) || (!entry.evidence ? 'Empty' : '');
    return (
      <button
        key={entry.path}
        type="button"
        onClick={() => enterFolder(entry.path, 'card')}
        className={cn(CARD_SURFACE, 'flex min-h-12 flex-col gap-1.5 p-3')}
      >
        <div className="flex items-center gap-2 text-sm font-semibold leading-5 text-foreground">
          <Folder aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
          <span className="min-w-0 truncate">{entry.name}</span>
        </div>
        {entry.summary && (
          <p className="line-clamp-2 text-[length:var(--type-ui-size)] leading-[var(--type-ui-leading)] text-muted-foreground">
            {entry.summary}
          </p>
        )}
        {countsText && (
          <p className="text-xs leading-4 text-muted-foreground tabular-nums">{countsText}</p>
        )}
      </button>
    );
  };

  const renderDocumentCard = (item: DocumentCatalogItem, section: 'documents' | 'search' | 'evidence' | 'drafts' | 'ai') => {
    const ago = item.modifiedAt ? agoText(item.modifiedAt, nowDate) : '';
    return (
      <button
        key={item.path}
        type="button"
        data-doc-path={item.path}
        data-doc-card-section={section}
        onClick={(e) => handleCardClick(item, e.currentTarget)}
        className={cn(
          CARD_SURFACE,
          'grid grid-cols-[80px_minmax(0,1fr)] items-start gap-3 p-3',
        )}
      >
        <DocMiniThumbnail kind={item.kind} />
        <div className="flex min-w-0 flex-col gap-1">
          <span className="line-clamp-2 break-words text-sm font-semibold leading-5 text-foreground" title={item.title}>
            {item.title}
          </span>
          {item.excerpt && (
            <span className="line-clamp-2 break-words text-[length:var(--type-ui-size)] leading-[var(--type-ui-leading)] text-muted-foreground">
              {item.excerpt}
            </span>
          )}
          <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs leading-4 text-muted-foreground">
            <KindLabel kind={kindLabelFor(item.kind)} className="text-xs leading-4" />
            <span className="min-w-0 truncate font-mono" title={item.path}>{item.path}</span>
            {ago && <span className="shrink-0 tabular-nums">{ago}</span>}
            {!readOnly && readerDrafts[item.path]?.dirty && <Pill>Unsaved draft</Pill>}
          </span>
        </div>
      </button>
    );
  };

  const renderRecentCard = (item: DocumentRow) => {
    const label = item.repo ? `${item.repo} · ${item.path}` : item.path;
    const ago = agoText(item.modifiedAt, nowDate);
    return (
      <button
        key={`recent:${documentRowKey(item)}`}
        type="button"
        data-doc-path={item.path}
        data-doc-repo={item.repo}
        data-doc-card-section="recent"
        onClick={(event) => handleCardClick(item, event.currentTarget)}
        className={cn(CARD_SURFACE, 'flex min-w-0 flex-col gap-1 p-3')}
      >
        <span className="line-clamp-2 break-words text-sm font-semibold leading-5 text-foreground" title={item.title}>{item.title}</span>
        <span className="flex items-center gap-1.5 text-xs leading-4 text-muted-foreground">
          <span className="min-w-0 truncate font-mono" title={label}>{label}</span>
          {ago && <span className="shrink-0 tabular-nums">· {ago}</span>}
        </span>
        {!item.repo && !readOnly && readerDrafts[item.path]?.dirty && <Pill className="self-start">Unsaved draft</Pill>}
      </button>
    );
  };

  const renderRepositoryRow = (item: RepositoryDocumentRow) => {
    const label = `${item.repo} · ${item.path}`;
    return (
      <button
        key={documentRowKey(item)}
        type="button"
        data-doc-path={item.path}
        data-doc-repo={item.repo}
        data-doc-card-section="search"
        onClick={(event) => handleCardClick(item, event.currentTarget)}
        className={cn(CARD_SURFACE, 'flex min-h-12 min-w-0 flex-col gap-1 p-3')}
      >
        <span className="line-clamp-2 break-words text-sm font-semibold leading-5 text-foreground" title={item.title}>{item.title}</span>
        <span className="w-full truncate font-mono text-xs leading-4 text-muted-foreground" title={label}>{label}</span>
        {item.exact && <Pill>Exact match</Pill>}
      </button>
    );
  };

  const renderPictureCard = (item: DocumentRow, section: 'pictures' | 'search' | 'evidence') => {
    const ago = item.modifiedAt ? agoText(item.modifiedAt, nowDate) : '';
    const key = documentRowKey(item);
    const label = item.repo ? `${item.repo} · ${item.path}` : section === 'search' ? item.path : item.name;
    const isBroken = brokenImages.has(key);
    return (
      <button
        key={key}
        type="button"
        data-doc-path={item.path}
        data-doc-repo={item.repo}
        data-doc-card-section={section}
        onClick={(e) => handleCardClick(item, e.currentTarget)}
        className={cn(
          CARD_SURFACE,
          'flex flex-col overflow-hidden p-0',
        )}
      >
        <div className="flex aspect-video w-full items-center justify-center overflow-hidden border-b border-border bg-muted/30">
          {isBroken ? (
            <FileImage aria-hidden="true" className="size-6 text-muted-foreground" />
          ) : (
            <img
              loading="lazy"
              decoding="async"
              src={documentFileUrl(workspaceId, item.path, item.repo)}
              alt=""
              onError={() => markBrokenImage(key)}
              className="size-full object-cover object-top"
            />
          )}
        </div>
        <div className="flex min-w-0 flex-col gap-0.5 p-2.5">
          <span className="truncate text-sm font-semibold leading-5 text-foreground" title={item.title}>{item.title}</span>
          <span className="flex items-center gap-2 text-xs leading-4 text-muted-foreground">
            <span className="min-w-0 truncate font-mono" title={item.repo ? label : undefined}>{label}</span>
            {item.exact && <span className="shrink-0">Exact match</span>}
            {ago && <span className="shrink-0 tabular-nums">{ago}</span>}
          </span>
        </div>
      </button>
    );
  };

  const backLabel = folder ? folder.split('/').at(-1)! : ARTIFACTS_LABEL;
  const readingFolder = readerRepo ? folder : readerItem?.folder ?? openPath?.split('/').slice(0, -1).join('/') ?? folder;
  const readingItems = catalog && readingFolder !== folder ? folderItems(catalog, readingFolder) : visibleItems;
  const readingFiles = isSearching ? searchResults : [
    ...[...readingItems.documents, ...readingItems.pictures].filter(item => !isAiArtifact(item.path)),
    ...aiFiles,
  ];
  const repoReaderItem = readerRepo
    ? [...repoResults, ...recentRepoItems].find(item => item.repo === readerRepo && item.path === openPath)
    : undefined;
  const navigation = {
    backLabel,
    folderLabel: isSearching ? 'Search results' : readingFolder || ARTIFACTS_LABEL,
    folders: catalog && !isSearching && readingFolder !== folder ? childFolders(catalog, readingFolder) : visibleFolders,
    files: !isSearching && readerItem && !readingFiles.some(file => file.path === readerItem.path) ? [readerItem, ...readingFiles] : readingFiles,
    repositories: isSearching ? repoResults : readerRepo ? recentRepoItems : [],
    aiExpanded,
    searchStatus: isSearching ? repoSearchStatus : undefined,
    searchTruncated: repoSearchData?.truncated,
    openDocument,
  };
  const handleNavFolder = (path: string) => enterFolder(path, 'card');

  const availableFolders = useMemo(
    () => (catalog?.folders ?? []).filter((entry) => !entry.evidence).map((entry) => entry.path),
    [catalog?.folders],
  );

  const readerManagedReadOnly = openPath
    ? (readerItem ? isManagedReadOnlyItem(readerItem) : openPath.toLowerCase() === 'agents.md')
    : false;
  const readerReadOnlyReason = readerPreviewData?.readOnlyReason ?? readerItem?.readOnlyReason;
  const showReadOnlyReason = !readOnly && readerReadOnlyReason && (
    readerManagedReadOnly || readerReadOnlyReason === "ContextSpace's own store file cannot be edited directly."
  );
  const readerEditable = Boolean(
    !readOnly
    && workspaceOpenPath
    && (readerItem ? readerItem.editable : true)
    && (readerPreviewData?.editable ?? true)
    && !readerManagedReadOnly
    && (readerKind === 'markdown' || readerKind === 'text' || readerKind === 'html'),
  );
  const recoverableDrafts = readOnly ? [] : Object.entries(readerDrafts).flatMap(([path, draft]): DocumentCatalogItem[] => {
    if (!draft.dirty || !draft.recovered) return [];
    const item = itemByPath.get(path);
    // The folded groups (evidence and "For the AI") would hide a recovered draft, so it is listed here instead.
    if (item && (isSearching || (item.folder === folder && !item.evidence && !isAiArtifact(item.path)))) return [];
    if (isSearching && !path.toLowerCase().includes(query.trim().toLowerCase())) return [];
    if (item) return folder === '' ? [item] : [];
    const name = path.split('/').at(-1)!;
    return [{
      path, name, folder: path.slice(0, -name.length).replace(/\/$/, ''),
      title: name, kind: inferKindFromPath(path), size: 0, modifiedAt: draft.updatedAt ?? '',
      excerpt: '', evidence: false, editable: true,
    }];
  });

  const handleDragEnter = (event: DragEvent<HTMLDivElement>) => {
    if (readOnly || openPath !== null || !event.dataTransfer?.types?.includes('Files')) return;
    event.preventDefault();
    dragDepthRef.current += 1;
    setIsDraggingFiles(true);
  };

  const handleDragOver = (event: DragEvent<HTMLDivElement>) => {
    if (readOnly || openPath !== null || !event.dataTransfer?.types?.includes('Files')) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
  };

  const handleDragLeave = (event: DragEvent<HTMLDivElement>) => {
    if (readOnly || openPath !== null) return;
    if (!event.dataTransfer?.types?.includes('Files')) return;
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      setIsDraggingFiles(false);
    }
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    dragDepthRef.current = 0;
    setIsDraggingFiles(false);
    if (readOnly || openPath !== null) return;
    if (!event.dataTransfer?.files?.length) return;
    event.preventDefault();
    void processUploadFiles(event.dataTransfer.files);
  };

  const folderIsEvidence = catalog ? isFolderEvidence(catalog, folder) : false;
  const isEmptyFolder =
    !isSearching
    && Boolean(catalog)
    && changedLately.length === 0
    && visibleFolders.length === 0
    && visibleItems.documents.length === 0
    && visibleItems.pictures.length === 0
    && evidenceSummary.totalCount === 0;

  return (
    <div
      data-documents-page=""
      className="@container relative flex h-full min-h-0 min-w-0 flex-1 flex-col bg-background text-foreground"
    >
      {/* Compact hairline header */}
      <header
        className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-border bg-card/60 px-4 py-2 @[48rem]:px-5"
      >
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2.5 gap-y-1">
          <h2 className="shrink-0 text-base font-semibold leading-6 text-foreground">{ARTIFACTS_LABEL}</h2>
          <nav ref={crumbsRef} aria-label="Breadcrumbs" className="min-w-0">
            <ol className="flex flex-wrap items-center gap-0.5 text-xs leading-4">
              {breadcrumbs.map((crumb, idx) => {
                const isCurrent = idx === breadcrumbs.length - 1 && !isSearching;
                return (
                  <li key={crumb.path || '__root__'} className="flex min-w-0 items-center gap-0.5">
                    {idx > 0 && <ChevronRight aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />}
                    <button
                      type="button"
                      onClick={() => enterFolder(crumb.path, 'crumb')}
                      aria-current={isCurrent ? 'page' : undefined}
                      className={cn(
                        'inline-flex min-h-6 max-w-full items-center rounded-md px-1.5 py-0.5 text-xs leading-4 transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-ring',
                        isCurrent
                          ? 'font-semibold text-foreground'
                          : 'font-medium text-primary hover:bg-accent/60 hover:underline',
                      )}
                    >
                      <span className="truncate">{crumb.label}</span>
                    </button>
                  </li>
                );
              })}
            </ol>
          </nav>
        </div>

        <div className="flex w-full min-w-0 flex-wrap items-center gap-1.5 @[56rem]:ml-auto @[56rem]:w-auto @[56rem]:shrink-0">
          <div className="relative min-w-0 basis-full @[56rem]:w-72 @[56rem]:flex-auto @[64rem]:w-84">
            <Search
              aria-hidden="true"
              className="pointer-events-none absolute left-2.5 top-1/2 z-10 size-3.5 -translate-y-1/2 text-muted-foreground"
            />
            <Input
              ref={searchRef}
              type="search"
              size="sm"
              value={query}
              onChange={(event) => handleSearchChange(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Escape' && query) {
                  event.preventDefault();
                  event.stopPropagation();
                  clearSearch();
                }
              }}
              placeholder="Find an artifact by title, words or path"
              aria-label="Find an artifact by title, words or path"
              className={cn('w-full pl-5 sm:text-[length:var(--type-ui-size)]', query ? 'pr-7' : 'pr-0.5')}
            />
            {query && (
              <IconButton
                size="xs"
                label="Clear search"
                icon={<X />}
                onClick={clearSearch}
                className="absolute right-0.5 top-1/2 z-10 -translate-y-1/2"
              />
            )}
          </div>
          {!readOnly && (
            <div className="flex shrink-0 flex-wrap items-center gap-1.5">
              <Button
                ref={newDocTriggerRef}
                type="button"
                size="sm"
                variant={openPath ? 'outline' : 'default'}
                data-testid="new-document-button"
                onClick={requestOpenNewDoc}
              >
                <FilePlus aria-hidden="true" />
                <span>New document</span>
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                data-testid="upload-document-button"
                disabled={uploading}
                onClick={() => fileInputRef.current?.click()}
              >
                {uploading ? <Spinner aria-hidden="true" className="size-3.5" /> : <Upload aria-hidden="true" />}
                <span>{uploading ? 'Uploading…' : 'Upload'}</span>
              </Button>
              <Button
                ref={newFolderTriggerRef}
                type="button"
                size="sm"
                variant="outline"
                data-testid="new-folder-button"
                onClick={requestOpenNewFolder}
              >
                <FolderPlus aria-hidden="true" />
                <span>New folder</span>
              </Button>
              <input
                ref={fileInputRef}
                type="file"
                multiple
                className="hidden"
                aria-hidden="true"
                tabIndex={-1}
                onChange={(event) => {
                  if (event.target.files && event.target.files.length > 0) {
                    void processUploadFiles(event.target.files);
                  }
                  event.target.value = '';
                }}
              />
            </div>
          )}
          {panelActions}
        </div>
      </header>

      {(uploadErrors.length > 0 || uploadConflicts.length > 0) && (
        <div className="max-h-[25%] shrink-0 overflow-y-auto px-4 pt-3">
          {uploadErrors.length > 0 && (
            <Alert variant="error" role="alert" data-testid="upload-error-banner" className="mb-4 py-2.5 text-xs">
              <AlertTitle className="text-xs font-semibold leading-4 text-foreground">
                Upload could not complete
              </AlertTitle>
              <AlertDescription className="gap-0.5 text-xs leading-4 text-foreground">
                {uploadErrors.map((errMsg, index) => (
                  <p key={`${index}-${errMsg}`}>{errMsg}</p>
                ))}
              </AlertDescription>
              <AlertAction>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => setUploadErrors([])}
                >
                  Dismiss
                </Button>
              </AlertAction>
            </Alert>
          )}

          {uploadConflicts.map((entry) => (
            <Alert key={entry.id} variant="warning" role="alert" data-testid="upload-conflict-banner" className="mb-4 py-2.5 text-xs">
              <AlertDescription className="text-xs leading-4 text-foreground">
                <span>
                  <span className="font-mono">{entry.targetPath}</span> already exists. Keep both or skip?
                </span>
              </AlertDescription>
              <AlertAction className="flex-wrap">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={uploading}
                  onClick={() => void handleKeepBothUpload(entry)}
                >
                  Keep both
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={uploading}
                  onClick={() => setUploadConflicts((prev) => prev.filter((item) => item.id !== entry.id))}
                >
                  Skip
                </Button>
              </AlertAction>
            </Alert>
          ))}
        </div>
      )}

      {/* Keep the grid mounted so its scroll position and card focus survive reading. */}
      <div
        hidden={openPath !== null}
        onDragEnter={handleDragEnter}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        className="min-h-0 flex-1 overflow-hidden"
      >
        <section
          ref={listRef}
          aria-label="Artifacts list"
          tabIndex={-1}
          onKeyDown={handleArtifactListKeys}
          className="@container h-full min-w-0 overflow-y-auto px-4 pb-10 pt-4 @[48rem]:px-5"
        >
          {isDraggingFiles && !readOnly && (
            <div
              role="status"
              data-testid="documents-drop-zone"
              className="pointer-events-none sticky top-2 z-10 mb-4 rounded-card border-2 border-dashed border-primary bg-card/95 px-4 py-3 text-center text-xs font-medium leading-4 text-foreground shadow-sm"
            >
              Drop files to add to {folder ? `"${folder}"` : 'workspace root'}
            </div>
          )}

          {catalogQuery.isPending && !catalog && (
            <div role="status" className="flex h-48 items-center justify-center gap-2 text-sm text-muted-foreground">
              <Spinner aria-hidden="true" className="size-4" />
              <span>Loading artifacts</span>
            </div>
          )}

          {recoverableDrafts.length > 0 && (
            <div className="mb-6 space-y-2">
              <h3 className="text-sm font-semibold">Recovered drafts</h3>
              <div className="grid grid-cols-1 gap-2.5 @[28rem]:grid-cols-2 @[52rem]:grid-cols-3">
                {recoverableDrafts.map((item) => renderDocumentCard(item, 'drafts'))}
              </div>
            </div>
          )}

          {catalogQuery.isError && !catalog && (
            <Empty>
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <Folder />
                </EmptyMedia>
                <EmptyTitle>Could not load artifacts</EmptyTitle>
                <EmptyDescription>
                  {catalogQuery.error instanceof Error ? catalogQuery.error.message : 'Unable to read workspace artifacts.'}
                </EmptyDescription>
              </EmptyHeader>
              <Button variant="outline" size="sm" onClick={() => void catalogQuery.refetch()}>
                Retry
              </Button>
            </Empty>
          )}

          {catalog && isSearching && (
            <div className="space-y-5">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h3 className="text-[length:var(--type-ui-size)] font-semibold leading-5 text-muted-foreground">
                  Found {searchResults.length + repoResults.length}
                </h3>
                {totalEvidenceInCatalog > 0 && (
                  <Button
                    size="sm"
                    variant="outline"
                    aria-expanded={showEvidence}
                    onClick={() => setShowEvidence((prev) => !prev)}
                  >
                    {showEvidence ? 'Hide evidence' : 'Include evidence'}
                  </Button>
                )}
              </div>

              {searchResults.length === 0 && repoResults.length === 0 && repoSearchStatus === 'complete' ? (
                <Empty>
                  <EmptyHeader>
                    <EmptyMedia variant="icon">
                      <Search />
                    </EmptyMedia>
                    <EmptyTitle>No matching artifacts</EmptyTitle>
                    <EmptyDescription>
                      Nothing matched &ldquo;{searchTerm}&rdquo; in this workspace and its repositories. Try another title, word, or path.
                    </EmptyDescription>
                  </EmptyHeader>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={clearSearch}
                  >
                    Clear search
                  </Button>
                </Empty>
              ) : (
                <>
                  {searchDocuments.length > 0 && (
                    <div className="grid grid-cols-1 gap-2.5 @[40rem]:grid-cols-2">
                      {searchDocuments.map((item) => renderDocumentCard(item, 'search'))}
                    </div>
                  )}
                  {searchPictures.length > 0 && (
                    <div className="space-y-2">
                      <h4 className="text-[length:var(--type-ui-size)] font-semibold leading-5 text-muted-foreground">
                        Pictures <span className="font-normal tabular-nums">{searchPictures.length}</span>
                      </h4>
                      <div className="grid grid-cols-1 gap-3 @[26rem]:grid-cols-2 @[46rem]:grid-cols-3">
                        {searchPictures.map(item => renderPictureCard(item, 'search'))}
                      </div>
                    </div>
                  )}
                  {repoDocuments.length + repoPictures.length > 0 && (
                    <div className="space-y-2">
                      <h4 className="text-sm font-semibold text-muted-foreground">In your repositories</h4>
                      {repoDocuments.length > 0 && (
                        <div className="grid grid-cols-1 gap-2.5 @[40rem]:grid-cols-2">
                          {repoDocuments.map(renderRepositoryRow)}
                        </div>
                      )}
                      {repoPictures.length > 0 && (
                        <>
                          <h5 className="text-sm font-semibold text-muted-foreground">Pictures</h5>
                          <div className="grid grid-cols-1 gap-3 @[26rem]:grid-cols-2 @[46rem]:grid-cols-3">
                            {repoPictures.map(item => renderPictureCard(item, 'search'))}
                          </div>
                        </>
                      )}
                    </div>
                  )}
                  {repoSearchStatus === 'searching' && (
                    <p role="status" className="text-sm text-muted-foreground">Searching repositories…</p>
                  )}
                  {repoSearchStatus === 'incomplete' && (
                    <p role="status" className="text-sm text-muted-foreground">Repository search is incomplete. Try a more specific path or search again.</p>
                  )}
                  {repoSearchData?.truncated && (
                    <p className="text-sm text-muted-foreground">More repository results match. Refine your search to see them.</p>
                  )}
                </>
              )}
            </div>
          )}

          {catalog && !isSearching && (
            <div className="space-y-6">
              {(changedLately.length > 0 || (folder === '' && recentRepoDocuments.length > 0) || recentRepoIncomplete) && (
                <div className="space-y-2">
                  <h3 className="flex items-baseline gap-2 text-[length:var(--type-ui-size)] font-semibold leading-5 text-muted-foreground">
                    <span>Changed lately</span>
                    <span className="text-xs font-normal">logs left out</span>
                  </h3>
                  <div className="grid grid-cols-1 gap-2.5 @[28rem]:grid-cols-2 @[52rem]:grid-cols-4">
                    {changedLately.map(renderRecentCard)}
                    {recentRepoDocuments.map(renderRecentCard)}
                  </div>
                  {recentRepoIncomplete && (
                    <p role="status" className="text-sm text-muted-foreground">Recent repository changes are incomplete.</p>
                  )}
                </div>
              )}

              {visibleFolders.length > 0 && (
                <div className="space-y-2">
                  <h3 className="flex items-baseline gap-2 text-[length:var(--type-ui-size)] font-semibold leading-5 text-muted-foreground">
                    <span>Folders</span>
                    <span className="text-xs font-normal tabular-nums">{visibleFolders.length}</span>
                  </h3>
                  <div className="grid grid-cols-1 gap-2.5 @[28rem]:grid-cols-2 @[52rem]:grid-cols-3">
                    {visibleFolders.map(renderFolderCard)}
                  </div>
                </div>
              )}

              {visibleItems.documents.length > 0 && (
                <div className="space-y-2">
                  <h3 className="flex items-baseline gap-2 text-[length:var(--type-ui-size)] font-semibold leading-5 text-muted-foreground">
                    <span>{folderIsEvidence ? 'Evidence files' : 'Documents & pages'}</span>
                    <span className="text-xs font-normal tabular-nums">{visibleItems.documents.length}</span>
                  </h3>
                  <div className="grid grid-cols-1 gap-2.5 @[40rem]:grid-cols-2">
                    {visibleItems.documents.map((item) => renderDocumentCard(item, 'documents'))}
                  </div>
                </div>
              )}

              {visibleItems.pictures.length > 0 && (
                <div className="space-y-2">
                  <h3 className="flex items-baseline gap-2 text-[length:var(--type-ui-size)] font-semibold leading-5 text-muted-foreground">
                    <span>Pictures</span>
                    <span className="text-xs font-normal tabular-nums">{visibleItems.pictures.length}</span>
                  </h3>
                  <div className="grid grid-cols-1 gap-3 @[26rem]:grid-cols-2 @[46rem]:grid-cols-3">
                    {visibleItems.pictures.map((item) => renderPictureCard(item, 'pictures'))}
                  </div>
                </div>
              )}

              {evidenceSummary.totalCount > 0 && (
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-3 rounded-card border border-dashed border-border bg-card/50 px-3.5 py-2.5">
                    <div className="flex min-w-0 items-center gap-2.5 text-[length:var(--type-ui-size)] leading-5 text-muted-foreground">
                      <Folder aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
                      <span>
                        <strong className="font-semibold text-foreground">Evidence and logs</strong> ·{' '}
                        <span className="tabular-nums">
                          {evidenceSummary.totalCount} {evidenceSummary.totalCount === 1 ? 'file' : 'files'}
                        </span>{' '}
                        (test logs, hashes, review reports). Folded away so they never crowd the artifacts.
                      </span>
                    </div>
                    <Button
                      size="sm"
                      variant="outline"
                      aria-expanded={showEvidence}
                      onClick={() => setShowEvidence((prev) => !prev)}
                    >
                      {showEvidence ? 'Hide' : 'Show them'}
                    </Button>
                  </div>

                  {showEvidence && (
                    <div className="space-y-4">
                      {evidenceSummary.folders.length > 0 && (
                        <div className="grid grid-cols-1 gap-2.5 @[28rem]:grid-cols-2 @[52rem]:grid-cols-3">
                          {evidenceSummary.folders.map(renderFolderCard)}
                        </div>
                      )}
                      {evidenceSummary.files.length > 0 && (
                        <div className="grid grid-cols-1 gap-2.5 @[40rem]:grid-cols-2">
                          {evidenceSummary.files.map((item) =>
                            item.kind === 'image' ? renderPictureCard(item, 'evidence') : renderDocumentCard(item, 'evidence'),
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

              {isEmptyFolder && !hasAiFiles && (
                <Empty>
                  <EmptyHeader>
                    <EmptyMedia variant="icon">
                      <Folder />
                    </EmptyMedia>
                    <EmptyTitle>No artifacts here</EmptyTitle>
                    <EmptyDescription>
                      {folder ? `No artifacts or subfolders inside "${folder}".` : 'No workspace artifacts found yet.'}
                    </EmptyDescription>
                  </EmptyHeader>
                  {!readOnly && (
                    <div className="mt-3 flex flex-wrap justify-center gap-2">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={requestOpenNewDoc}
                      >
                        <FilePlus aria-hidden="true" />
                        <span>New document</span>
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={uploading}
                        onClick={() => fileInputRef.current?.click()}
                      >
                        <Upload aria-hidden="true" />
                        <span>Upload files</span>
                      </Button>
                    </div>
                  )}
                </Empty>
              )}
            </div>
          )}
          {hasAiFiles && (
            <AiArtifactGroup expanded={aiExpanded} onToggle={() => setShowAi(!aiExpanded)} className="mt-6">
              <div className="grid grid-cols-1 gap-2.5 pt-2 @[40rem]:grid-cols-2">
                {aiFiles.map(item => renderDocumentCard(item, 'ai'))}
                {aiRepositoryFiles.map(renderRepositoryRow)}
              </div>
            </AiArtifactGroup>
          )}
        </section>
      </div>

      {/* In Split mode the reader fills only the Artifacts pane. */}
      {active && stateWorkspaceKey === workspaceKey && openPath !== null && !draftsReady && (
        <div role="status" className="flex flex-1 items-center justify-center gap-2 text-sm text-muted-foreground">
          <Spinner aria-hidden="true" className="size-4" />
          <span>Checking for a local draft</span>
        </div>
      )}
      {active && stateWorkspaceKey === workspaceKey && openPath !== null && draftsReady && (
        <div
          ref={overlayRef}
          role="region"
          aria-label="Document reader"
          data-documents-reader=""
          className="flex min-h-0 min-w-0 flex-1 bg-background"
        >
          {showNavRail && (
            <DocumentsNavRail
              {...navigation}
              onBack={handleNavBack}
              onFolder={handleNavFolder}
              onFile={handleCardClick}
              onHide={() => toggleNavRail(false)}
            />
          )}
          <DocumentViewer
            key={documentRowKey({ path: openPath, repo: readerRepo })}
            fill
            fillFrame
            className="min-w-0 flex-1"
            backLabel={backLabel}
            hideBackWide={showNavRail}
            leading={(
              <DocumentsNavPopup
                {...navigation}
                onBack={handleNavBack}
                onFolder={handleNavFolder}
                onFile={handleCardClick}
                railVisible={showNavRail}
                onShowRail={() => toggleNavRail(true)}
              />
            )}
            onAskInCLI={!readOnly && askInCLI ? () => askInCLI(askCard({ kind: 'file', title: readerItem?.title ?? openPath, path: readerRepo ? `${readerRepo}/${openPath}` : openPath })) : undefined}
            title={openPath}
            displayTitle={readerItem?.title ?? repoReaderItem?.title}
            focusableTitle={Boolean(readerRepo)}
            preview={readerPreviewData}
            fileUrl={documentFileUrl(workspaceId, openPath, readerRepo)}
            downloadHref={`${documentFileUrl(workspaceId, openPath, readerRepo)}&download=1`}
            share={readerRepo ? undefined : {
              docPath: openPath,
              kind: readerKind,
              resolveImageUrl: (src) => {
                const target = classifyMarkdownLink(src, { workspaceRoot: workspacePath, documentPath: openPath });
                return target.kind === 'workspace-file' ? documentFileUrl(workspaceId, target.path) : null;
              },
            }}
            browserHref={!readerRepo && readerKind === 'html' ? `${documentFileUrl(workspaceId, openPath, readerRepo)}&open=1` : undefined}
            links={makeMarkdownLinks(openPath)}
            raw={readerRaw}
            onToggleRaw={
              readerKind === 'markdown' || readerKind === 'html'
                ? () => setReaderRaw((prev) => !prev)
                : undefined
            }
            rawLabels={readerKind === 'markdown' ? ['View source', 'View formatted'] : ['View source', 'View page']}
            onClose={closeReader}
            editable={readerEditable}
            onSave={
              readerEditable
                ? (content, options) => handleReaderSave(openPath, content, options)
                : undefined
            }
            onSaveAsCopy={
              readerEditable
                ? (content) => handleReaderSaveAsCopy(openPath, content)
                : undefined
            }
            onMove={
              !readerRepo && !readOnly && !readerManagedReadOnly
                ? (to) => handleReaderMove(openPath, to)
                : undefined
            }
            notice={
              readerRepo ? (
                <p className="mb-3 truncate text-xs text-muted-foreground" title={`in ${readerRepo} · read-only`}>
                  in {readerRepo} · read-only
                </p>
              ) : showReadOnlyReason ? (
                <p
                  data-testid="reader-readonly-reason"
                  className="mb-3 shrink-0 rounded-md border border-border bg-muted/40 px-3 py-2 text-xs leading-4 text-muted-foreground"
                >
                  {readerReadOnlyReason}
                </p>
              ) : undefined
            }
            initialEditing={readerEditable && (readerInitialEditing || Boolean(readerDrafts[openPath]?.editing))}
            initialDraft={readerEditable ? readerDrafts[openPath] : undefined}
            draftStorageError={draftStorageError}
            onDraftStateChange={readerRepo ? undefined : (state) => handleReaderDraftStateChange(openPath, state)}
            externalModifiedAt={readerItem?.modifiedAt}
            navigationRef={navigationRef}
            status={
              readerPreviewQuery.isError ? (
                <div className="space-y-2">
                  <p role="alert" className="text-sm text-destructive">
                    {readerPreviewQuery.error instanceof Error ? readerPreviewQuery.error.message : 'Unable to open document.'}
                  </p>
                  <Button size="sm" variant="outline" onClick={() => void readerPreviewQuery.refetch()}>
                    Retry preview
                  </Button>
                </div>
              ) : (
                <div role="status" className="flex h-40 items-center justify-center gap-2 text-sm text-muted-foreground">
                  <Spinner aria-hidden="true" className="size-4" />
                  <span>Opening document…</span>
                </div>
              )
            }
          />
        </div>
      )}

      {!readOnly && (
        <>
          <NewDocumentDialog
            open={active && newDocOpen}
            onOpenChange={setNewDocOpen}
            workspaceId={workspaceId}
            initialFolder={folder}
            availableFolders={availableFolders}
            returnFocusRef={newDocTriggerRef}
            onCreated={handleDocumentCreated}
          />
          <NewFolderDialog
            open={active && newFolderOpen}
            onOpenChange={setNewFolderOpen}
            workspaceId={workspaceId}
            parentFolder={folder}
            returnFocusRef={newFolderTriggerRef}
            onCreated={handleFolderCreated}
          />
        </>
      )}
    </div>
  );
}
