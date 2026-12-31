import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { IconButton, Spinner } from '../../design/index.js';
import { useClockTick } from '../../lib/useClockTick.js';
import { usePageVisible } from '../../lib/usePageVisible.js';
import { cn } from '../../lib/utils.js';
import { askCard, type AskLine } from '../board/askText.js';
import { useFeedConnected } from '../progress/useScreenFeed.js';
import { workspaceMenuPath } from '../workspace-shell/destinations.js';
import { artifactOpenRequests, openInAppBrowser, useArtifactOpenRequest } from '../workspace-shell/openRequests.js';
import { toggleArtifactPin, useWorkspacePins } from '../workspace-shell/pinStore.js';
import { Pin } from 'lucide-react';
import type { DocumentViewerNavigation } from '../work-guidance/DocumentViewer.js';
import { artifactTitle, isAiArtifact, isSkillCopy } from './artifactFiles.js';
import { groupArtifacts, partCounts, searchArtifactGroups } from './artifactGroups.js';
import { ArtifactList } from './ArtifactList.js';
import { filterFolders, filterGroups, recoveredDrafts } from './artifactRows.js';
import {
  getWorkspaceDocumentDrafts,
  moveDocument,
  parseDocumentConflict,
  saveDocument,
  setWorkspaceDocumentDrafts,
  suggestCopyPath,
  type DocumentFolderResult,
  type DocumentSaveResult,
  type ReaderDocumentDraftState,
} from './documentMutations.js';
import { normalizeCatalogPath } from './documentsCatalog.js';
import { DocumentsHeader } from './DocumentsHeader.js';
import { DocumentsNavRail } from './DocumentsNavRail.js';
import { focusGridCard, isElementVisible } from './elementFocus.js';
import { NewDocumentDialog, NewFolderDialog } from './NewDocumentDialog.js';
import { OpenDocument } from './OpenDocument.js';
import { readerAccess, readerByline } from './readerPreview.js';
import { sameDocument, type DocumentRow } from './repositoryDocuments.js';
import { UploadNotices } from './UploadNotices.js';
import { useArtifactFilter, type FolderStep } from './useArtifactFilter.js';
import { useCatalogUpdates } from './useCatalogUpdates.js';
import { useDocumentCatalog } from './useDocumentCatalog.js';
import { useDocumentsShortcuts } from './useDocumentsShortcuts.js';
import { useDocumentUploads } from './useDocumentUploads.js';
import { useOpenReader } from './useOpenReader.js';
import { useDraftStorageError, useReaderDrafts } from './useReaderDrafts.js';
import { useReaderFocus, useReaderRail } from './useReaderFocus.js';
import { useReaderPreview } from './useReaderPreview.js';

export interface DocumentsPageProps {
  workspaceId: string;
  workspacePath?: string;
  workspaceName?: string;
  active: boolean;
  panelActions?: ReactNode;
  readOnly?: boolean;
  askInCLI?: (context: string | AskLine) => void;
}

/** Everything on the page belongs to one workspace in one folder, so another one starts a page of its own. */
export function DocumentsPage(props: DocumentsPageProps) {
  const workspaceKey = JSON.stringify([props.workspaceId, props.workspacePath]);
  return <WorkspaceDocuments key={workspaceKey} {...props} workspaceKey={workspaceKey} />;
}

function WorkspaceDocuments({
  workspaceKey,
  workspaceId,
  workspacePath,
  workspaceName,
  active,
  panelActions,
  readOnly = false,
  askInCLI,
}: DocumentsPageProps & { workspaceKey: string }) {
  const visible = usePageVisible();
  const listening = Boolean(workspaceId) && active && visible;
  useFeedConnected(workspaceId, listening);
  const clockNow = useClockTick();
  const nowDate = useMemo(() => new Date(clockNow), [clockNow]);

  const [draftSeed] = useState(() => getWorkspaceDocumentDrafts(workspaceKey));
  const [showPageNav, setShowPageNav] = useState(false);
  const [newDocOpen, setNewDocOpen] = useState(false);
  const [newFolderOpen, setNewFolderOpen] = useState(false);

  const listRef = useRef<HTMLElement>(null);
  const crumbsRef = useRef<HTMLElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  const newTriggerRef = useRef<HTMLButtonElement>(null);
  const navigationRef = useRef<DocumentViewerNavigation | null>(null);
  const { key: locationKey, state: locationState } = useLocation();
  const navigate = useNavigate();
  const handledListIntent = useRef<string | null>(null);

  const filter = useArtifactFilter({ active, seed: draftSeed, listRef, crumbsRef });
  const { folder, setFolder, query, searchTerm, isSearching, showEvidence, showParts, repoFilter, changeQuery, dropQuery, showFolder, showFolderOf } = filter;
  const { draftSync, readerDrafts, draftsReady, dropDraft, dropSavedDraft, observeDraft } = useReaderDrafts({
    workspaceId, workspaceKey, active, readOnly, seed: draftSeed,
  });
  const reader = useOpenReader({ seed: draftSeed, dropDraft, dropSavedDraft });
  const {
    openDocument, setOpenDocument, openPath, readerRepo, workspaceOpenPath, readerInitialEditing, stopInitialEditing,
    openReader, closeReader, followTo, readerOpenerRef, openerIdentityRef,
  } = reader;
  const draftStorageError = useDraftStorageError(draftSync, workspaceOpenPath);

  useEffect(() => {
    if (!active) {
      setNewDocOpen(false);
      setNewFolderOpen(false);
    }
  }, [active]);

  const { catalogQuery, catalog, itemByPath, claudeItem, agentsItem, repoSearchData, repoSearchStatus, repoRecentData } = useDocumentCatalog({
    workspaceId, workspaceName, active, listening, searchTerm, debouncedTerm: filter.debouncedTerm,
  });
  // CLAUDE.md is shown together with AGENTS.md, so its own path leads there.
  useEffect(() => {
    if (!readerRepo && claudeItem && agentsItem && openPath === claudeItem.path) {
      setOpenDocument({ path: agentsItem.path });
    }
  }, [readerRepo, claudeItem, agentsItem, openPath, setOpenDocument]);

  const readerItem = workspaceOpenPath ? itemByPath.get(workspaceOpenPath) ?? null : null;
  const reading = useReaderPreview({
    workspaceId, active, openPath, readerRepo, item: readerItem,
    claudeItem: !readerRepo && openPath && openPath === agentsItem?.path ? claudeItem : undefined,
  });

  // Keep the active workspace's editor draft across hide and unmount.
  useLayoutEffect(() => {
    setWorkspaceDocumentDrafts(workspaceKey, {
      folder, query, showEvidence, showParts, openPath: workspaceOpenPath, readerDrafts, opener: readerRepo ? null : openerIdentityRef.current,
    });
  }, [workspaceKey, folder, query, showEvidence, showParts, workspaceOpenPath, readerRepo, readerDrafts, openerIdentityRef]);

  const updates = useCatalogUpdates(workspaceId);
  const { recordSaved, recordMoved, recordFolder } = updates;

  /** Runs a step that leaves the open document, after its editor has asked about unsaved text. */
  const afterEdit = useCallback((navigate: () => void) => {
    const guard = navigationRef.current?.leaveEdit;
    if (guard) guard(navigate);
    else navigate();
  }, []);

  const artifactOpenRequest = useArtifactOpenRequest(workspaceId);
  const pins = useWorkspacePins(workspaceId);
  useEffect(() => {
    if (!active || !draftsReady || !artifactOpenRequest) return;
    const { path, repo } = artifactOpenRequest.request;
    artifactOpenRequests.acknowledge(workspaceId, artifactOpenRequest.id);
    afterEdit(() => openReader(path, null, { repo }));
  }, [active, draftsReady, artifactOpenRequest, workspaceId, afterEdit, openReader]);

  const handleNavBack = useCallback(() => (navigationRef.current?.close ?? closeReader)(), [closeReader]);
  useEffect(() => {
    if (!active || !draftsReady || handledListIntent.current === locationKey) return;
    if (typeof locationState?.artifactPath === 'string') {
      handledListIntent.current = locationKey;
      const target = locationState.artifactPath;
      afterEdit(() => openReader(target, null));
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
  }, [active, draftsReady, locationKey, locationState, openPath, handleNavBack, openReader, afterEdit]);

  const enterFolder = useCallback((nextFolder: string, via: FolderStep) => {
    const normalized = normalizeCatalogPath(nextFolder);
    if (normalized === folder && !repoFilter && !isSearching && (via === 'crumb' || !openPath)) return;
    afterEdit(() => {
      if (openPath) closeReader();
      showFolder(normalized, via);
    });
  }, [folder, repoFilter, isSearching, afterEdit, openPath, closeReader, showFolder]);

  const clearSearch = useCallback(() => {
    dropQuery();
    searchRef.current?.focus();
  }, [dropQuery]);

  const { showNavRail, toggleNavRail } = useReaderRail({ active, overlayRef, listRef });
  const { keepFocusInSearch } = useReaderFocus({ active, draftsReady, readerDrafts, reader, filter, overlayRef, listRef, searchRef });
  useDocumentsShortcuts({ active, openPath, isSearching, clearSearch, closeReader, navigationRef, overlayRef, listRef, searchRef });

  const handleSearchChange = (nextQuery: string) => {
    changeQuery(nextQuery);
    if (!nextQuery.trim() || openPath === null || readerInitialEditing || (workspaceOpenPath && readerDrafts[workspaceOpenPath]?.editing)) return;
    const rail = overlayRef.current?.querySelector('[data-documents-nav-rail]') ?? null;
    if (isElementVisible(rail)) return;
    keepFocusInSearch();
    closeReader();
  };

  const handleDocumentCreated = useCallback((saved: DocumentSaveResult) => {
    recordSaved(saved);
    showFolderOf(saved.name);
    openReader(saved.name, null, { initialEditing: true });
  }, [recordSaved, showFolderOf, openReader]);

  const { showAllRepos } = filter;
  const handleFolderCreated = useCallback((created: DocumentFolderResult) => {
    recordFolder(created.folder);
    showAllRepos();
  }, [recordFolder, showAllRepos]);

  const uploads = useDocumentUploads({
    workspaceId, active, readOnly, reading: openPath !== null, folder, items: catalog?.items, updates, showAllRepos,
  });

  const handleReaderSave = async (docPath: string, content: string, options?: { expectedRevision?: string; createOnly?: boolean }) => {
    const saved = await saveDocument(workspaceId, { name: docPath, content, ...options });
    recordSaved(saved);
    return saved;
  };

  const handleReaderSaveAsCopy = async (basePath: string, content: string) => {
    const existing = new Set((catalog?.items ?? []).map((i) => i.path));
    let candidate = suggestCopyPath(basePath, existing);
    for (let attempt = 0; attempt < 10; attempt += 1) {
      try {
        const saved = await saveDocument(workspaceId, { name: candidate, content, createOnly: true });
        recordSaved(saved);
        return () => {
          stopInitialEditing();
          followTo(saved.name);
        };
      } catch (error) {
        if (parseDocumentConflict(error)?.code !== 'ALREADY_EXISTS') throw error;
        existing.add(candidate);
        candidate = suggestCopyPath(basePath, existing);
      }
    }
    throw new Error('Could not find an available copy filename.');
  };

  const handleReaderMove = async (fromPath: string, toPath: string) => {
    const res = await moveDocument(workspaceId, fromPath, toPath);
    if (res.from === res.to) return;
    dropDraft(res.from);
    const stillOpen = workspaceOpenPath === res.from;
    recordMoved(res, stillOpen ? itemByPath.get(res.from) : undefined);
    if (!stillOpen) return;
    if (isAiArtifact(res.to)) {
      const destinationFolder = res.to.split('/').slice(0, -1).join('/');
      if (folder && folder !== destinationFolder) setFolder(destinationFolder);
      if (openerIdentityRef.current?.path === res.from) {
        readerOpenerRef.current = null;
        openerIdentityRef.current = { path: res.to, section: 'ai' };
      }
    }
    followTo(res.to);
  };

  const handleReaderDraftStateChange = (docPath: string, state: ReaderDocumentDraftState) => {
    if (readOnly) return;
    observeDraft(docPath, state);
    if (!state.editing) stopInitialEditing();
  };

  const handleCardClick = useCallback((item: DocumentRow, target: HTMLElement) => {
    if (sameDocument(item, openDocument)) return;
    afterEdit(() => openReader(item.path, target, { repo: item.repo }));
  }, [afterEdit, openReader, openDocument]);

  const baseGroups = useMemo(() => groupArtifacts(catalog, repoRecentData?.items ?? [], [workspaceId, workspaceName]),
    [catalog, repoRecentData, workspaceId, workspaceName]);
  const groups = useMemo(() => {
    const names = [workspaceId, workspaceName];
    if (isSearching) return searchArtifactGroups(catalog, repoSearchData?.items ?? [], names, query, showEvidence);
    // Who opens a folder asks for what is in it.
    const includeParts = showParts || Boolean(folder);
    if (!showEvidence && !includeParts) return baseGroups;
    return groupArtifacts(catalog, repoRecentData?.items ?? [], names, { includeEvidence: showEvidence, includeParts });
  }, [isSearching, showEvidence, showParts, folder, baseGroups, catalog, query, repoSearchData, repoRecentData, workspaceId, workspaceName]);
  const folders = useMemo(() => filterFolders(catalog, groups.written, showEvidence, showParts), [catalog, showEvidence, showParts, groups.written]);
  const parts = useMemo(() => partCounts(catalog?.items ?? []), [catalog]);
  const availableFolders = useMemo(
    () => (catalog?.folders ?? []).filter((entry) => !entry.evidence).map((entry) => entry.path),
    [catalog?.folders],
  );
  const { written, recent, ai } = filterGroups(groups, { folder, repoFilter, isSearching });
  const aiExpanded = filter.showAi ?? (isSearching && (ai.length > 0 || groups.skillResults.length > 0));
  const drafts = readOnly ? [] : recoveredDrafts({
    drafts: readerDrafts, itemByPath, folder, query, shown: aiExpanded ? [...written, ...ai] : written,
  });

  const repoReaderItem = readerRepo
    ? [...groups.recent, ...groups.ai, ...groups.skillResults, ...baseGroups.recent, ...baseGroups.ai].find(item => sameDocument(item, openDocument))
    : undefined;
  const displayTitle = openPath ? (readerItem?.title ?? repoReaderItem?.title
    ?? artifactTitle(openPath, reading.preview?.title ?? '', [workspaceId, workspaceName], Boolean(readerRepo))) : undefined;
  // For workspace AGENTS.md, wait until the catalog says whether there is a CLAUDE.md beside it (and if so, until both
  // are read), so a cold open never flashes the name of one of the two writers.
  const companionUnknown = !readerRepo && openPath?.toLowerCase() === 'agents.md' && catalogQuery.dataUpdatedAt === 0;
  const byline = readerByline({
    preview: reading.preview, answered: reading.answered, waiting: companionUnknown || reading.halfRead, item: readerItem, repoItem: repoReaderItem,
  });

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

  return (
    <div
      data-documents-page=""
      className="@container relative flex h-full min-h-0 min-w-0 flex-1 flex-col bg-background text-foreground"
    >
      <DocumentsHeader
        reading={Boolean(openPath)}
        navigation={navigation}
        railVisible={showPageNav}
        onShowRail={() => setShowPageNav(true)}
        panelActions={panelActions}
        searchRef={searchRef}
        query={query}
        onSearch={handleSearchChange}
        onClearSearch={clearSearch}
        readOnly={readOnly}
        uploading={uploads.uploading}
        onUpload={(files) => void uploads.uploadFiles(files)}
        newTriggerRef={newTriggerRef}
        onNewDocument={() => afterEdit(() => setNewDocOpen(true))}
        onNewFolder={() => afterEdit(() => setNewFolderOpen(true))}
      />
      <UploadNotices uploads={uploads} authorWarnings={updates.authorWarnings} onDismissWarnings={updates.clearAuthorWarnings} />

      {/* Keep the grid mounted so its scroll position and card focus survive reading. */}
      <div
        hidden={openPath !== null}
        {...uploads.dropTarget}
        className={cn('min-h-0 min-w-0 flex-1 overflow-hidden', !openPath && 'flex')}
      >
        {showPageNav && <DocumentsNavRail {...navigation} reading={false} onHide={() => setShowPageNav(false)} />}
        <ArtifactList
          workspaceId={workspaceId}
          listRef={listRef}
          crumbsRef={crumbsRef}
          catalogQuery={catalogQuery}
          filter={filter}
          folders={folders}
          folderCounts={baseGroups.folderCounts}
          repoCounts={baseGroups.repoCounts}
          written={written}
          recent={recent}
          ai={ai}
          skillResults={groups.skillResults}
          found={groups.total + groups.ai.length}
          evidenceCount={catalog?.items.filter(item => item.evidence && !isSkillCopy(item.path)).length ?? 0}
          parts={parts}
          aiExpanded={aiExpanded}
          drafts={drafts}
          hasUnsavedDraft={(path) => Boolean(readerDrafts[path]?.recovered && readerDrafts[path]?.dirty)}
          dragging={uploads.isDraggingFiles && !readOnly}
          now={nowDate}
          skillsHref={navigation.skillsHref}
          repoRecentIncomplete={repoRecentData?.incomplete}
          repoSearchStatus={repoSearchStatus}
          repoSearchTruncated={repoSearchData?.truncated}
          onOpen={handleCardClick}
          onShowAll={resetFilters}
          onFolder={(path) => enterFolder(path, 'crumb')}
          onRepo={filter.showRepo}
          onClearSearch={clearSearch}
        />
      </div>

      {active && openPath !== null && !draftsReady && (
        <div role="status" className="flex flex-1 items-center justify-center gap-2 text-sm text-muted-foreground">
          <Spinner aria-hidden="true" className="size-4" />
          <span>Checking for a local draft</span>
        </div>
      )}
      {active && openPath !== null && draftsReady && (
        <OpenDocument
          workspaceId={workspaceId}
          workspacePath={workspacePath}
          openPath={openPath}
          readerRepo={readerRepo}
          title={displayTitle}
          byline={byline}
          now={nowDate}
          reading={reading}
          access={readerAccess({ path: openPath, repo: readerRepo, kind: reading.kind, item: readerItem, preview: reading.preview, readOnly })}
          raw={reader.readerRaw}
          onToggleRaw={reader.toggleRaw}
          initialEditing={readerInitialEditing}
          draft={readerDrafts[openPath]}
          draftStorageError={draftStorageError}
          externalModifiedAt={readerItem?.modifiedAt}
          navigation={navigation}
          showNavRail={showNavRail}
          toggleNavRail={toggleNavRail}
          overlayRef={overlayRef}
          navigationRef={navigationRef}
          onBack={handleNavBack}
          onOpenFile={(path, opener) => openReader(path, opener, { repo: readerRepo })}
          onAskInCLI={!readOnly && askInCLI
            ? () => askInCLI(askCard({ kind: 'file', title: displayTitle ?? openPath, path: readerRepo ? `${readerRepo}/${openPath}` : openPath }))
            : undefined}
          onAskMessage={!readOnly && askInCLI
            ? (message) => askInCLI({ line: message, preserveFocus: false })
            : undefined}
          onOpenInBrowser={!readOnly ? (url, label) => {
            openInAppBrowser(workspaceId, { url, title: label });
            navigate(workspaceMenuPath(workspaceId, 'browser'));
          } : undefined}
          pinned={openPath ? pins.some((pin) => pin.kind === 'artifact' && pin.path === openPath && (pin.repo || undefined) === (readerRepo || undefined)) : false}
          onTogglePin={!readOnly && openPath ? () => toggleArtifactPin(workspaceId, {
            path: openPath,
            repo: readerRepo,
            label: openPath.split('/').pop() || openPath,
            fileKind: reading.kind,
          }) : undefined}
          headerActions={!readOnly && openPath && reading.kind !== 'html' ? (
            <IconButton
              type="button"
              size="xs"
              label={pins.some((pin) => pin.kind === 'artifact' && pin.path === openPath && (pin.repo || undefined) === (readerRepo || undefined)) ? 'Unpin from workspace header' : 'Pin to workspace header'}
              aria-pressed={pins.some((pin) => pin.kind === 'artifact' && pin.path === openPath && (pin.repo || undefined) === (readerRepo || undefined))}
              icon={<Pin className={cn('size-3.5', pins.some((pin) => pin.kind === 'artifact' && pin.path === openPath && (pin.repo || undefined) === (readerRepo || undefined)) && 'text-primary')} aria-hidden="true" />}
              onClick={() => toggleArtifactPin(workspaceId, {
                path: openPath,
                repo: readerRepo,
                label: openPath.split('/').pop() || openPath,
                fileKind: reading.kind,
              })}
            />
          ) : undefined}
          onClose={closeReader}
          onSave={(content, options) => handleReaderSave(openPath, content, options)}
          onSaveAsCopy={(content) => handleReaderSaveAsCopy(openPath, content)}
          onMove={(to) => handleReaderMove(openPath, to)}
          onDraftStateChange={(state) => handleReaderDraftStateChange(openPath, state)}
        />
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
