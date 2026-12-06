import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type DragEvent, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocation } from 'react-router-dom';
import { ChevronDown, FileImage, FilePlus, FileText, Folder, FolderPlus, Plus, Search, Upload, X } from 'lucide-react';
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
  Menu,
  MenuItem,
  MenuPopup,
  MenuTrigger,
  chipClass,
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
import { artifactTitle, handleArtifactListKeys, isAiArtifact, isSkillCopy } from './artifactFiles.js';
import { artifactAuthorLabel, artifactEditedLabel, artifactFullCalendarDate } from './artifactAuthor.js';
import { ARTIFACTS_LABEL } from '../workspace-shell/destinations.js';
import { DocumentsNavRail, DocumentsNavPopup, AiArtifactGroup, ArtifactSkillsLink } from './DocumentsNavRail.js';
import { artifactDescription, descriptionParts, groupArtifacts, mergeAiInstructionsAuthorship, searchArtifactGroups, REPO_ARTIFACTS, REPO_ARTIFACTS_HINT, withClaudeInstructions, WRITTEN_ARTIFACTS, type ArtifactRow } from './artifactGroups.js';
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
  cleanDocumentCatalog,
  documentCatalogKey,
  inferKindFromPath,
  normalizeCatalogPath,
  type DocumentCatalog,
  type DocumentCatalogItem,
  type DocumentCatalogKind,
} from './documentsCatalog.js';

import {
  documentRowKey, repositorySearchState, sameDocument,
  recentRepositoryDocuments,
  repositoryDocumentSearch, type DocumentLocation, type DocumentRow,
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
  const [showAi, setShowAi] = useState<boolean | undefined>(() => draftSeed?.opener?.section === 'ai' ? true : undefined);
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
  const [repoFilter, setRepoFilter] = useState<string>();
  const [showPageNav, setShowPageNav] = useState(false);
  const [showNavRail, setShowNavRail] = useState(true);
  const navToggleFocus = useRef(false);

  const [newDocOpen, setNewDocOpen] = useState(false);
  const [newFolderOpen, setNewFolderOpen] = useState(false);
  const [isDraggingFiles, setIsDraggingFiles] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadErrors, setUploadErrors] = useState<string[]>([]);
  const [authorWarnings, setAuthorWarnings] = useState<string[]>([]);
  const [uploadConflicts, setUploadConflicts] = useState<
    Array<{ id: string; file: File; folder: string; targetPath: string }>
  >([]);

  const listRef = useRef<HTMLElement>(null);
  const crumbsRef = useRef<HTMLElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const newTriggerRef = useRef<HTMLButtonElement>(null);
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
    setRepoFilter(undefined);
    setShowPageNav(false);
    setNewDocOpen(false);
    setNewFolderOpen(false);
    setIsDraggingFiles(false);
    setUploading(false);
    setUploadErrors([]);
    setAuthorWarnings([]);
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
    workspaceId, listening && stateWorkspaceKey === workspaceKey,
  ));
  const recentRepoIncomplete = repoRecent.data?.incomplete;
  const catalog = catalogQuery.data;
  const claudeItem = catalog?.items.find(item => item.path.toLowerCase() === 'claude.md');
  const agentsItem = catalog?.items.find(item => item.path.toLowerCase() === 'agents.md');
  const itemByPath = useMemo(() => new Map(catalog?.items.map(item => [item.path, {
    ...item, title: artifactTitle(item.path, item.title, [workspaceId, workspaceName]),
  }])), [catalog, workspaceId, workspaceName]);
  useEffect(() => {
    if (!readerRepo && claudeItem && agentsItem && openPath === claudeItem.path) {
      setOpenDocument({ path: agentsItem.path });
    }
  }, [readerRepo, claudeItem, agentsItem, openPath]);

  const readerItem = workspaceOpenPath ? itemByPath.get(workspaceOpenPath) ?? null : null;
  const readerKind: DocumentCatalogKind = readerItem?.kind ?? (openPath ? inferKindFromPath(openPath) : 'text');
  const isBinaryReaderKind = readerKind === 'image' || readerKind === 'pdf' || readerKind === 'download';

  const readerPreviewNeedsFetch = Boolean(
    active
    && stateWorkspaceKey === workspaceKey
    && openPath,
  );
  const readerPreviewQuery = useQuery<DocumentPreviewData, Error>({
    queryKey: readerRepo
      ? ['documents-repository-preview', workspaceId, readerRepo, openPath]
      : ['documents-page-preview', workspaceId, openPath ?? ''],
    queryFn: ({ signal }) =>
      apiFetch<DocumentPreviewData>(
        `${documentsUrl}/preview?name=${encodeURIComponent(openPath!)}${readerRepo ? `&repo=${encodeURIComponent(readerRepo)}` : ''}${isBinaryReaderKind ? '&meta=1' : ''}`,
        { signal },
      ),
    enabled: readerPreviewNeedsFetch,
    staleTime: 30_000,
    retry: false,
  });

  const showClaudeInstructions = Boolean(!readerRepo && openPath && openPath === agentsItem?.path && claudeItem);
  const claudePreview = useQuery<DocumentPreviewData, Error>({
    queryKey: ['documents-page-preview', workspaceId, claudeItem?.path, claudeItem?.modifiedAt],
    queryFn: ({ signal }) => apiFetch<DocumentPreviewData>(
      `${documentsUrl}/preview?name=${encodeURIComponent(claudeItem!.path)}`, { signal },
    ),
    enabled: readerPreviewNeedsFetch && !isBinaryReaderKind && showClaudeInstructions,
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

  const previewResponseData = readerPreviewQuery.data;
  const previewResponseUpdatedAt = readerPreviewQuery.dataUpdatedAt;
  const claudeResponseData = claudePreview.data;
  const claudeResponseUpdatedAt = claudePreview.dataUpdatedAt;

  const readerPreviewData: DocumentPreviewData | null = useMemo(() => {
    if (!openPath) return null;
    if (isBinaryReaderKind) {
      const metaResolved = previewResponseUpdatedAt > 0 && Boolean(previewResponseData);
      return {
        name: openPath,
        kind: readerKind,
        size: previewResponseData?.size ?? readerItem?.size,
        modifiedAt: previewResponseData?.modifiedAt ?? readerItem?.modifiedAt,
        ...(metaResolved
          ? {
              ...(previewResponseData?.author ? { author: previewResponseData.author } : {}),
              ...(previewResponseData?.updatedBy ? { updatedBy: previewResponseData.updatedBy } : {}),
            }
          : {
              ...(readerItem?.author ? { author: readerItem.author } : {}),
              ...(readerItem?.updatedBy ? { updatedBy: readerItem.updatedBy } : {}),
            }),
      };
    }
    if (!previewResponseData) return null;
    if (showClaudeInstructions) {
      if (claudeResponseUpdatedAt === 0 || !claudeResponseData) {
        // Suppress single-source byline until both AGENTS.md and CLAUDE.md resolve.
        return {
          ...previewResponseData,
          author: undefined,
          updatedBy: undefined,
        };
      }
      const merged = mergeAiInstructionsAuthorship(previewResponseData, claudeResponseData);
      return {
        ...previewResponseData,
        author: merged.author,
        updatedBy: merged.updatedBy,
        modifiedAt: merged.modifiedAt ?? previewResponseData.modifiedAt,
        content: previewResponseData.content !== undefined && claudeResponseData.content !== undefined
          ? withClaudeInstructions(previewResponseData.content, claudeResponseData.content)
          : previewResponseData.content,
      };
    }
    return previewResponseData;
  }, [openPath, isBinaryReaderKind, readerKind, readerItem, previewResponseData, previewResponseUpdatedAt, showClaudeInstructions, claudeResponseData, claudeResponseUpdatedAt]);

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
      author?: string;
      updatedBy?: string;
      authorResolved?: boolean;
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
        const author = entry.authorResolved ? entry.author : (entry.author ?? prevItem?.author);
        const updatedBy = entry.authorResolved ? entry.updatedBy : (entry.updatedBy ?? prevItem?.updatedBy);
        const nextItem: DocumentCatalogItem = {
          path: normalized,
          name: itemName,
          folder: itemFolder,
          kind: entry.kind,
          size: entry.size,
          modifiedAt: entry.modifiedAt,
          title: entry.title ?? prevItem?.title ?? artifactTitle(normalized, '', []),
          excerpt: entry.excerpt ?? prevItem?.excerpt ?? '',
          ...(author ? { author } : {}),
          ...(updatedBy ? { updatedBy } : {}),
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
        ...(res.author ? { author: res.author } : {}),
        ...(res.updatedBy ? { updatedBy: res.updatedBy } : {}),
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
    if (!active || !draftsReady || handledListIntent.current === locationKey) return;
    if (typeof locationState?.artifactPath === 'string') {
      handledListIntent.current = locationKey;
      const target = locationState.artifactPath;
      const follow = () => openReader(target, null);
      const guard = navigationRef.current?.leaveEdit;
      if (guard) guard(follow);
      else follow();
      return;
    }
    if (locationState?.artifactsList !== true) return;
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
  }, [active, draftsReady, locationKey, locationState, openPath, handleNavBack, openReader]);

  const applyFolderNavigation = useCallback((nextFolder: string, via: 'card' | 'crumb') => {
    const normalized = normalizeCatalogPath(nextFolder);
    pendingFolderFocusRef.current = via;
    setFolder(normalized);
    setRepoFilter(undefined);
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
    if (normalized === folder && !repoFilter && !isSearching && (via === 'crumb' || !openPath)) return;
    afterEdit(() => {
      if (openPath) closeReader();
      applyFolderNavigation(normalized, via);
    });
  }, [folder, repoFilter, isSearching, afterEdit, openPath, closeReader, applyFolderNavigation]);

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
            author: saved.author,
            updatedBy: saved.updatedBy,
            authorResolved: true,
            editable: true,
          });
          if (saved.authorWarning) {
            setAuthorWarnings((prev) => (prev.includes(saved.authorWarning!) ? prev : [...prev, saved.authorWarning!]));
          }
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
    setShowAi(undefined);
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
        author: saved.author,
        updatedBy: saved.updatedBy,
        authorResolved: true,
        editable: true,
      });
      if (saved.authorWarning) {
        setAuthorWarnings((prev) => (prev.includes(saved.authorWarning!) ? prev : [...prev, saved.authorWarning!]));
      }
      void queryClient.invalidateQueries({ queryKey: documentCatalogKey(workspaceId) });

      const slash = saved.name.lastIndexOf('/');
      const docFolder = slash < 0 ? '' : saved.name.slice(0, slash);
      if (docFolder !== folder) {
        setFolder(docFolder);
        setShowEvidence(false);
      }
      setQuery('');
      setDebouncedTerm('');

      setRepoFilter(undefined);
      openReader(saved.name, null, { initialEditing: true });
    },
    [seedPreviewCache, upsertCatalogItem, queryClient, workspaceId, folder, openReader],
  );

  const handleFolderCreated = useCallback(
    (created: DocumentFolderResult) => {
      upsertCatalogFolder(created.folder);
      setRepoFilter(undefined);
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
          queryClient.removeQueries({ queryKey: ['documents-page-preview', workspaceId, uploaded.name] });
          upsertCatalogItem({
            path: uploaded.name,
            kind: uploaded.kind,
            size: uploaded.size,
            modifiedAt: uploaded.modifiedAt,
            author: uploaded.author,
            updatedBy: uploaded.updatedBy,
            authorResolved: true,
            editable: uploaded.kind === 'markdown' || uploaded.kind === 'text' || uploaded.kind === 'html',
          });
          if (uploaded.authorWarning) {
            setAuthorWarnings((prev) => (prev.includes(uploaded.authorWarning!) ? prev : [...prev, uploaded.authorWarning!]));
          }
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
        setRepoFilter(undefined);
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
            queryClient.removeQueries({ queryKey: ['documents-page-preview', workspaceId, uploaded.name] });
            upsertCatalogItem({
              path: uploaded.name,
              kind: uploaded.kind,
              size: uploaded.size,
              modifiedAt: uploaded.modifiedAt,
              author: uploaded.author,
              updatedBy: uploaded.updatedBy,
              authorResolved: true,
              editable: uploaded.kind === 'markdown' || uploaded.kind === 'text' || uploaded.kind === 'html',
            });
            if (uploaded.authorWarning) {
              setAuthorWarnings((prev) => (prev.includes(uploaded.authorWarning!) ? prev : [...prev, uploaded.authorWarning!]));
            }
            void queryClient.invalidateQueries({ queryKey: documentCatalogKey(workspaceId) });
            setUploadConflicts((prev) => prev.filter((item) => item.id !== entry.id));
            setRepoFilter(undefined);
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
        author: saved.author,
        updatedBy: saved.updatedBy,
        authorResolved: true,
        editable: true,
      });
      if (saved.authorWarning) {
        setAuthorWarnings((prev) => (prev.includes(saved.authorWarning!) ? prev : [...prev, saved.authorWarning!]));
      }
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
      queryClient.removeQueries({ queryKey: ['documents-page-preview', workspaceId, res.to] });
      if (res.authorWarning) {
        setAuthorWarnings((prev) => (prev.includes(res.authorWarning!) ? prev : [...prev, res.authorWarning!]));
      }
      if (workspaceOpenPath === res.from) {
        const previous = itemByPath.get(res.from);
        if (previous) {
          upsertCatalogItem({
            ...previous,
            path: res.to,
            author: res.author,
            updatedBy: res.updatedBy,
            authorResolved: true,
          }, res.from);
        }
        if (isAiArtifact(res.to)) {
          const destinationFolder = res.to.split('/').slice(0, -1).join('/');
          if (folder && folder !== destinationFolder) setFolder(destinationFolder);
          if (openerIdentityRef.current?.path === res.from) {
            readerOpenerRef.current = null;
            openerIdentityRef.current = { path: res.to, section: 'ai' };
          }
        }
      }
      void queryClient.invalidateQueries({ queryKey: documentCatalogKey(workspaceId) });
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
    const target = (overlayRef.current ?? listRef.current?.parentElement)?.querySelector(`button[aria-label="${label}"]`) ?? null;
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

  const baseGroups = useMemo(() => groupArtifacts(catalog, repoRecent.data?.items ?? [], [workspaceId, workspaceName]),
    [catalog, repoRecent.data, workspaceId, workspaceName]);
  const groups = useMemo(() => {
    const names = [workspaceId, workspaceName];
    if (isSearching) return searchArtifactGroups(catalog, repoSearchData?.items ?? [], names, query, showEvidence);
    if (!showEvidence) return baseGroups;
    return groupArtifacts(catalog, repoRecent.data?.items ?? [], names, { includeEvidence: true });
  }, [isSearching, showEvidence, baseGroups, catalog, query, repoSearchData, repoRecent.data, workspaceId, workspaceName]);
  const folders = useMemo(() => (catalog?.folders ?? []).filter(entry =>
    !isSkillCopy(entry.path) && (showEvidence || !entry.evidence) &&
    (!isAiArtifact(`${entry.path}/file.md`) || groups.written.some(item => item.folder === entry.path || item.folder.startsWith(`${entry.path}/`))),
  ).sort((a, b) => a.path.localeCompare(b.path)), [catalog, showEvidence, groups.written]);
  const totalEvidence = catalog?.items.filter(item => item.evidence && !isSkillCopy(item.path)).length ?? 0;
  const inFolder = (item: ArtifactRow, path: string) => item.folder === path || item.folder.startsWith(`${path}/`);
  const written = !isSearching && repoFilter ? [] : groups.written.filter(item => isSearching || !folder || inFolder(item, folder));
  const recent = !isSearching && folder ? [] : groups.recent.filter(item => isSearching || !repoFilter || item.repo === repoFilter);
  const ai = !isSearching && folder ? groups.ai.filter(item => !item.repo && inFolder(item, folder))
    : !isSearching && repoFilter ? groups.ai.filter(item => item.repo === repoFilter) : groups.ai;
  const aiExpanded = showAi ?? (isSearching && (ai.length > 0 || groups.skillResults.length > 0));
  const repoReaderItem = readerRepo
    ? [...groups.recent, ...groups.ai, ...groups.skillResults, ...baseGroups.recent, ...baseGroups.ai].find(item => sameDocument(item, openDocument))
    : undefined;
  const displayTitle = openPath ? (readerItem?.title ?? repoReaderItem?.title
    ?? artifactTitle(openPath, readerPreviewData?.title ?? '', [workspaceId, workspaceName], Boolean(readerRepo))) : undefined;
  // A resolved network response (dataUpdatedAt > 0) stays authoritative even if a later refetch fails.
  // For workspace AGENTS.md, wait until catalog establishes whether a CLAUDE.md companion exists
  // (and if so, until both previews resolve) so a cold open never flashes a single-source byline.
  const previewAuthoritative = Boolean(readerPreviewNeedsFetch && previewResponseUpdatedAt > 0 && readerPreviewData);
  const isWorkspaceAgentsPath = Boolean(!readerRepo && openPath && openPath.toLowerCase() === 'agents.md');
  const waitingForAiCompanionCheck = isWorkspaceAgentsPath && catalogQuery.dataUpdatedAt === 0;
  const suppressUnmergedAiAuthor = waitingForAiCompanionCheck
    || (showClaudeInstructions && (previewResponseUpdatedAt === 0 || claudeResponseUpdatedAt === 0));
  const readerModifiedAt = readerPreviewData?.modifiedAt ?? readerItem?.modifiedAt ?? repoReaderItem?.modifiedAt;
  const readerAuthor = suppressUnmergedAiAuthor
    ? undefined
    : (previewAuthoritative ? readerPreviewData?.author : (readerPreviewData?.author ?? readerItem?.author ?? repoReaderItem?.author));
  const readerUpdatedBy = suppressUnmergedAiAuthor
    ? undefined
    : (previewAuthoritative ? readerPreviewData?.updatedBy : (readerPreviewData?.updatedBy ?? readerItem?.updatedBy ?? repoReaderItem?.updatedBy));
  const backLabel = 'All artifacts';
  const resetFilters = () => {
    if (folder || repoFilter || isSearching) enterFolder('', 'crumb');
  };
  const navigation = {
    folders: isSearching ? [] : folders, folderCounts: groups.folderCounts,
    written: groups.written, recent: groups.recent, ai: groups.ai, skillResults: groups.skillResults,
    aiExpanded: isSearching && aiExpanded, searchStatus: isSearching ? repoSearchStatus : undefined,
    searchTruncated: repoSearchData?.truncated, openDocument,
    skillsHref: `/workspaces/${encodeURIComponent(workspaceId)}/skills`,
    onBack: openPath ? handleNavBack : resetFilters, onFile: handleCardClick,
  };

  const renderArtifactCard = (item: ArtifactRow, section: string) => {
    const edited = artifactEditedLabel({
      modifiedAt: item.modifiedAt,
      updatedBy: item.updatedBy,
      author: item.author,
      now: nowDate,
    });
    const fullDate = artifactFullCalendarDate(item.modifiedAt);
    const authorLabel = artifactAuthorLabel(item.author);
    const description = artifactDescription(item);
    const group = item.repo || item.folder;
    const isSkill = isSkillCopy(item.path);
    const hasFooter = Boolean(isSkill || group || authorLabel);
    const Icon = item.kind === 'image' ? FileImage : FileText;
    return <button key={documentRowKey(item)} type="button" data-doc-path={item.path} data-doc-repo={item.repo}
      data-doc-card-section={section} title={[authorLabel, item.repo, item.path, item.claudePath].filter(Boolean).join(' · ')}
      className={cn(CARD_SURFACE, 'grid w-full min-w-0 grid-cols-[auto_minmax(0,1fr)] items-start gap-2.5 px-3.5 py-2.5')}
      onClick={event => handleCardClick(item, event.currentTarget)}>
      <Icon aria-hidden="true" className="mt-1 size-4 text-muted-foreground" />
      <span className="min-w-0">
        <span className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
          <span className="min-w-40 flex-1 truncate text-sm font-semibold" data-artifact-title="">{item.title}</span>
          {edited && <time dateTime={item.modifiedAt || undefined} title={fullDate || undefined} className="max-w-full truncate text-xs tabular-nums text-muted-foreground">{edited}</time>}
        </span>
        {(section === 'drafts' || (!item.repo && readerDrafts[item.path]?.recovered && readerDrafts[item.path]?.dirty)) && <span className="block text-xs text-muted-foreground">Unsaved draft</span>}
        {description && <span className="mt-0.5 block truncate text-sm text-muted-foreground">
          {descriptionParts(description).map((part, index) => part.code
            ? <code key={index} className="rounded-sm bg-muted px-1 font-mono text-xs text-foreground">{part.text}</code>
            : part.text)}
        </span>}
        {hasFooter && <span className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1">
          {isSkill && <span className="text-xs text-muted-foreground">Skill</span>}
          {group && !isSkill && <span className="max-w-full truncate rounded-sm bg-muted px-1.5 text-xs">{group.split('/').at(-1)}</span>}
          {authorLabel && <span className="text-xs font-medium text-foreground/85" data-artifact-author="">{authorLabel}</span>}
        </span>}
        {item.exact && <span className="block text-xs text-muted-foreground">Exact match</span>}
      </span>
    </button>;
  };

  const availableFolders = useMemo(
    () => (catalog?.folders ?? []).filter((entry) => !entry.evidence).map((entry) => entry.path),
    [catalog?.folders],
  );

  const readerManagedReadOnly = openPath
    ? (readerItem ? isManagedReadOnlyItem(readerItem) : openPath.toLowerCase() === 'agents.md')
    : false;
  const readOnlyReason = readerPreviewData?.readOnlyReason ?? readerItem?.readOnlyReason;
  const readerReadOnlyReason = openPath?.toLowerCase() === 'plan.md' && readOnlyReason === 'Managed on the Board database — edit steps on the Board.'
    ? 'Edit the plan on the Board'
    : readOnlyReason;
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
    if (!draft.dirty || !draft.recovered || isSkillCopy(path)) return [];
    const item = itemByPath.get(path);
    // The folded groups (evidence and "For the AI") would hide a recovered draft, so it is listed here instead.
    if (item && (written.some(file => file.path === path) || (aiExpanded && ai.some(file => !file.repo && file.path === path)))) return [];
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

  return (
    <div
      data-documents-page=""
      className="@container relative flex h-full min-h-0 min-w-0 flex-1 flex-col bg-background text-foreground"
    >
      <header className={cn('flex w-full max-w-[55rem] shrink-0 flex-wrap items-start gap-2 px-4 pt-5 @[48rem]:px-6',
        openPath && 'max-w-none items-center border-b border-border py-2')}>
        <div className="min-w-0 flex-1">
          <h2 className="text-lg font-semibold">{ARTIFACTS_LABEL}</h2>
          {!openPath && <p className="text-sm text-muted-foreground">What you and the AI wrote for this work, and docs that changed in its repos.</p>}
        </div>
        {!openPath && <div className="flex shrink-0 items-center gap-1">
          <DocumentsNavPopup {...navigation} railVisible={showPageNav} onShowRail={() => setShowPageNav(true)} />
          {panelActions}
        </div>}
        <div className={cn('flex w-full min-w-0 flex-wrap items-center gap-2', openPath && '@[46rem]:w-auto @[46rem]:flex-nowrap')}>
          <div className={cn('relative order-2 min-w-0 basis-full @[34rem]:order-none @[34rem]:basis-auto @[34rem]:flex-[1_1_16rem]', openPath && '@[46rem]:w-80 @[46rem]:flex-none')}>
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
              placeholder="Search by title, author or path"
              aria-label="Search by title, author or path"
              className={cn('w-full pl-8 sm:text-[length:var(--type-ui-size)]', query ? 'pr-7' : 'pr-0.5')}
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
              <Button type="button" size="sm" variant="outline" data-testid="upload-document-button"
                disabled={uploading} onClick={() => fileInputRef.current?.click()}>
                {uploading ? <Spinner aria-hidden="true" className="size-3.5" /> : <Upload aria-hidden="true" />}
                <span>{uploading ? 'Uploading…' : 'Upload'}</span>
              </Button>
              <Menu>
                <MenuTrigger ref={newTriggerRef} render={<Button size="sm" variant={openPath ? 'outline' : 'default'} />}>
                  <Plus aria-hidden="true" /> New <ChevronDown aria-hidden="true" />
                </MenuTrigger>
                <MenuPopup align="end">
                  <MenuItem data-testid="new-document-button" onClick={requestOpenNewDoc}><FilePlus aria-hidden="true" /> Document</MenuItem>
                  <MenuItem data-testid="new-folder-button" onClick={requestOpenNewFolder}><FolderPlus aria-hidden="true" /> Folder</MenuItem>
                </MenuPopup>
              </Menu>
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
          {openPath && panelActions}
        </div>
      </header>

      {(uploadErrors.length > 0 || uploadConflicts.length > 0 || authorWarnings.length > 0) && (
        <div className="max-h-[25%] shrink-0 overflow-y-auto px-4 pt-3">
          {authorWarnings.length > 0 && (
            <Alert variant="warning" role="status" data-testid="author-warning-banner" className="mb-4 py-2.5 text-xs">
              <AlertTitle className="text-xs font-semibold leading-4 text-foreground">
                Artifact saved, but author metadata could not be updated
              </AlertTitle>
              <AlertDescription className="gap-0.5 text-xs leading-4 text-foreground">
                {authorWarnings.map((warningMsg, index) => (
                  <p key={`${index}-${warningMsg}`}>{warningMsg}</p>
                ))}
              </AlertDescription>
              <AlertAction>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => setAuthorWarnings([])}
                >
                  Dismiss
                </Button>
              </AlertAction>
            </Alert>
          )}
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
        className={cn('min-h-0 min-w-0 flex-1 overflow-hidden', !openPath && 'flex')}
      >
        {showPageNav && <DocumentsNavRail {...navigation} reading={false} onHide={() => setShowPageNav(false)} />}
        <section
          ref={listRef}
          aria-label="Artifacts list"
          tabIndex={-1}
          onKeyDown={handleArtifactListKeys}
          className="@container h-full min-w-0 flex-1 overflow-y-auto px-4 pb-10 pt-3 @[48rem]:px-6"
        >
          <div className="max-w-[52rem]">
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
                {recoverableDrafts.map((item) => renderArtifactCard(item, 'drafts'))}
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

          {catalog && <>
            <nav ref={crumbsRef} aria-label="Filter artifacts" className="mb-5 flex flex-wrap items-center gap-1.5">
              <button type="button" aria-pressed={!folder && !repoFilter && !isSearching} className={cn(chipClass({ selected: !folder && !repoFilter && !isSearching }), 'gap-1 rounded-full text-xs')} onClick={resetFilters}>All</button>
              {folders.filter(entry => !entry.evidence).map(entry => <button key={entry.path} type="button" title={entry.path}
                aria-pressed={!isSearching && folder === entry.path} className={cn(chipClass({ selected: !isSearching && folder === entry.path }), 'gap-1 rounded-full text-xs max-w-full truncate')}
                onClick={() => enterFolder(entry.path, 'crumb')}>
                <span className="min-w-0 truncate">{entry.name}</span> <span className="text-muted-foreground">{baseGroups.folderCounts.get(entry.path) ?? 0}</span>
              </button>)}
              {[...baseGroups.repoCounts].map(([repo, count]) => <button key={repo} type="button"
                aria-pressed={!isSearching && repoFilter === repo} className={cn(chipClass({ selected: !isSearching && repoFilter === repo }), 'gap-1 rounded-full text-xs max-w-full truncate')}
                onClick={() => { applyFolderNavigation('', 'crumb'); setRepoFilter(repo); }}>
                <span className="min-w-0 truncate">{repo}</span> <span className="text-muted-foreground">{count}</span>
              </button>)}
            </nav>
            {isSearching && <h3 className="mb-3 text-sm text-muted-foreground">Found {groups.total + groups.ai.length}</h3>}
            {totalEvidence > 0 && <Button size="sm" variant="ghost" aria-pressed={showEvidence} className="mb-3"
              onClick={() => setShowEvidence(value => !value)}>{showEvidence ? 'Hide evidence' : 'Include evidence'}</Button>}
            <div className="space-y-5">
              <section className="space-y-2">
                <h3 className="text-sm font-semibold">{WRITTEN_ARTIFACTS} <span className="font-normal text-muted-foreground">{written.length}</span></h3>
                {written.map(item => renderArtifactCard(item, isSearching ? 'search' : 'written'))}
              </section>
              <section className="space-y-2">
                <h3 className="text-sm font-semibold">{REPO_ARTIFACTS} <span className="font-normal text-muted-foreground">{recent.length} · {REPO_ARTIFACTS_HINT}</span></h3>
                {recent.map(item => renderArtifactCard(item, 'repository'))}
                {!isSearching && recentRepoIncomplete && <p role="status" className="text-sm text-muted-foreground">Recent repository changes are incomplete.</p>}
                {isSearching && repoSearchStatus === 'searching' && <p role="status" className="text-sm text-muted-foreground">Searching repositories…</p>}
                {isSearching && repoSearchStatus === 'incomplete' && <p role="status" className="text-sm text-muted-foreground">Repository search is incomplete. Try a more specific path or search again.</p>}
                {isSearching && repoSearchData?.truncated && <p className="text-sm text-muted-foreground">More repository results match. Refine your search to see them.</p>}
              </section>
              <AiArtifactGroup expanded={aiExpanded} count={ai.length} onToggle={() => setShowAi(!aiExpanded)}>
                <div className="space-y-2 pt-2">{[...ai, ...groups.skillResults].map(item => renderArtifactCard(item, 'ai'))}</div>
                <ArtifactSkillsLink href={navigation.skillsHref} />
              </AiArtifactGroup>
              {!written.length && !recent.length && !ai.length && !groups.skillResults.length && (!isSearching || repoSearchStatus === 'complete') && (
                <div className="space-y-2 text-sm text-muted-foreground">
                  <p>{isSearching ? 'No matching artifacts' : 'No artifacts here'}</p>
                  {isSearching && <p>Searched this workspace and its repositories.</p>}
                  {isSearching && <Button size="sm" variant="outline" onClick={clearSearch}>Clear search</Button>}
                </div>
              )}
            </div>
          </>}
          </div>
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
              reading
              onBack={handleNavBack}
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
                railVisible={showNavRail}
                onShowRail={() => toggleNavRail(true)}
              />
            )}
            onAskInCLI={!readOnly && askInCLI ? () => askInCLI(askCard({ kind: 'file', title: displayTitle ?? openPath, path: readerRepo ? `${readerRepo}/${openPath}` : openPath })) : undefined}
            title={openPath}
            displayTitle={displayTitle}
            displayModifiedAt={readerModifiedAt}
            displayAuthor={readerAuthor}
            displayUpdatedBy={readerUpdatedBy}
            displayEditedAt={readerModifiedAt ? agoText(readerModifiedAt, nowDate) : undefined}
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
              ) : showClaudeInstructions && claudePreview.isError ? (
                <div role="status" className="mb-3 flex flex-wrap items-center gap-2 text-xs">
                  Could not read the extra instructions for Claude Code.
                  <Button size="sm" variant="outline" onClick={() => void claudePreview.refetch()}>Retry</Button>
                </div>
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
            returnFocusRef={newTriggerRef}
            onCreated={handleDocumentCreated}
          />
          <NewFolderDialog
            open={active && newFolderOpen}
            onOpenChange={setNewFolderOpen}
            workspaceId={workspaceId}
            parentFolder={folder}
            returnFocusRef={newTriggerRef}
            onCreated={handleFolderCreated}
          />
        </>
      )}
    </div>
  );
}
