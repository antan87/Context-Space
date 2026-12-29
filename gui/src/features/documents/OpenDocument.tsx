import { useCallback, useState, type ReactNode, type RefObject } from 'react';
import type { MarkdownDocumentLinks } from '../../components/ChatMarkdown.js';
import { classifyMarkdownLink } from '../../components/markdownLinks.js';
import { Button, Spinner } from '../../design/index.js';
import { documentFileUrl } from '../board/boardActions.js';
import { ReaderPage } from '../board/ReaderPage.js';
import { VideoReviewer } from '../video/VideoReviewer.js';
import { agoText } from '../plan/whatsNew.js';
import { DocumentViewer, type DocumentViewerNavigation, type DocumentViewerProps } from '../work-guidance/DocumentViewer.js';
import type { ReaderDocumentDraftState } from './documentMutations.js';
import { DocumentsNavPopup, DocumentsNavRail, type DocumentsNavigation } from './DocumentsNavRail.js';
import type { ReaderAccess, ReaderByline } from './readerPreview.js';
import { documentRowKey } from './repositoryDocuments.js';
import type { ReaderPreview } from './useReaderPreview.js';

/** The open document beside the list of files. In Split mode it fills only the Artifacts pane. */
export function OpenDocument({
  workspaceId, workspacePath, openPath, readerRepo, title, byline, now, reading, access, raw, onToggleRaw, initialEditing, draft,
  draftStorageError, externalModifiedAt, navigation, showNavRail, toggleNavRail, overlayRef, navigationRef,
  onBack, onOpenFile, onAskInCLI, onAskMessage, onOpenInBrowser, pinned, onTogglePin, headerActions, onClose, onSave, onSaveAsCopy, onMove, onDraftStateChange,
}: {
  workspaceId: string;
  workspacePath?: string;
  openPath: string;
  readerRepo?: string;
  title?: string;
  byline: ReaderByline;
  now: Date;
  reading: ReaderPreview;
  access: ReaderAccess;
  raw: boolean;
  onToggleRaw: () => void;
  initialEditing: boolean;
  draft?: ReaderDocumentDraftState;
  draftStorageError: DocumentViewerProps['draftStorageError'];
  externalModifiedAt?: string;
  navigation: DocumentsNavigation;
  showNavRail: boolean;
  toggleNavRail: (show: boolean) => void;
  overlayRef: RefObject<HTMLDivElement | null>;
  navigationRef: RefObject<DocumentViewerNavigation | null>;
  onBack: () => void;
  onOpenFile: (path: string, opener: HTMLElement | null) => void;
  onAskInCLI?: () => void;
  onAskMessage?: (message: string) => void;
  onOpenInBrowser?: (url: string, title?: string) => void;
  pinned?: boolean;
  onTogglePin?: () => void;
  headerActions?: ReactNode;
  onClose: () => void;
  onSave: DocumentViewerProps['onSave'];
  onSaveAsCopy: DocumentViewerProps['onSaveAsCopy'];
  onMove: DocumentViewerProps['onMove'];
  onDraftStateChange: DocumentViewerProps['onDraftStateChange'];
}) {
  const docKey = documentRowKey({ path: openPath, repo: readerRepo });
  const [viewLink, setViewLink] = useState<{ key: string; url: string } | null>(null);
  const activeViewUrl = viewLink?.key === docKey ? viewLink.url : null;
  const handleViewUrlReady = useCallback((url: string) => {
    setViewLink({ key: docKey, url });
  }, [docKey]);
  const links: MarkdownDocumentLinks = {
    workspaceRoot: readerRepo ? undefined : workspacePath,
    documentPath: openPath,
    resolveReferences: !readerRepo,
    fileUrl: (name) => documentFileUrl(workspaceId, name, readerRepo),
    onOpenFile: (linkedPath, _line, opener) => onOpenFile(linkedPath, opener ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null)),
  };
  const isHtml = reading.kind === 'html';
  const isVideo = reading.kind === 'video';
  return (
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
          onBack={onBack}
          onHide={() => toggleNavRail(false)}
        />
      )}
      <DocumentViewer
        key={docKey}
        fill
        fillFrame
        className="min-w-0 flex-1"
        backLabel="All artifacts"
        hideBackWide={showNavRail}
        leading={(
          <DocumentsNavPopup
            {...navigation}
            onBack={onBack}
            railVisible={showNavRail}
            onShowRail={() => toggleNavRail(true)}
          />
        )}
        headerActions={headerActions}
        onAskInCLI={onAskInCLI}
        title={openPath}
        displayTitle={title}
        displayModifiedAt={byline.modifiedAt}
        displayAuthor={byline.author}
        displayUpdatedBy={byline.updatedBy}
        displayEditedAt={byline.modifiedAt ? agoText(byline.modifiedAt, now) : undefined}
        focusableTitle={Boolean(readerRepo)}
        preview={reading.preview}
        renderCustomBody={isHtml ? ({ raw: isRaw }) => (
          <ReaderPage
            workspaceId={workspaceId}
            path={openPath}
            repo={readerRepo}
            raw={isRaw}
            onViewUrlReady={handleViewUrlReady}
            onAskInCLI={onAskMessage}
            onOpenInBrowser={onOpenInBrowser}
            pinned={pinned}
            onTogglePin={onTogglePin}
          />
        ) : isVideo ? () => (
          <VideoReviewer
            workspaceId={workspaceId}
            path={openPath}
            repo={readerRepo}
            onViewUrlReady={handleViewUrlReady}
            onAskInCLI={onAskMessage}
          />
        ) : undefined}
        customBodyFramed={(isHtml && !raw) || isVideo}
        fileUrl={documentFileUrl(workspaceId, openPath, readerRepo)}
        downloadHref={(isHtml || isVideo) && activeViewUrl ? `${activeViewUrl}?download=1` : `${documentFileUrl(workspaceId, openPath, readerRepo)}&download=1`}
        share={readerRepo ? undefined : {
          docPath: openPath,
          kind: reading.kind,
          resolveImageUrl: (src) => {
            const target = classifyMarkdownLink(src, { workspaceRoot: workspacePath, documentPath: openPath });
            return target.kind === 'workspace-file' ? documentFileUrl(workspaceId, target.path) : null;
          },
        }}
        browserHref={isHtml ? (activeViewUrl ?? (!readerRepo ? `${documentFileUrl(workspaceId, openPath, readerRepo)}&open=1` : undefined)) : undefined}
        links={links}
        raw={raw}
        onToggleRaw={
          reading.kind === 'markdown' || reading.kind === 'html'
            ? onToggleRaw
            : undefined
        }
        rawLabels={reading.kind === 'markdown' ? ['View source', 'View formatted'] : ['View source', 'View page']}
        onClose={onClose}
        editable={access.editable}
        onSave={access.editable ? onSave : undefined}
        onSaveAsCopy={access.editable ? onSaveAsCopy : undefined}
        onMove={access.movable ? onMove : undefined}
        notice={
          readerRepo ? (
            <p className="mb-3 truncate text-xs text-muted-foreground" title={`in ${readerRepo} · read-only`}>
              in {readerRepo} · read-only
            </p>
          ) : reading.claudeQuery?.isError ? (
            <div role="status" className="mb-3 flex flex-wrap items-center gap-2 text-xs">
              Could not read the extra instructions for Claude Code.
              <Button size="sm" variant="outline" onClick={() => void reading.claudeQuery?.refetch()}>Retry</Button>
            </div>
          ) : access.reason ? (
            <p
              data-testid="reader-readonly-reason"
              className="mb-3 shrink-0 rounded-md border border-border bg-muted/40 px-3 py-2 text-xs leading-4 text-muted-foreground"
            >
              {access.reason}
            </p>
          ) : undefined
        }
        initialEditing={access.editable && (initialEditing || Boolean(draft?.editing))}
        initialDraft={access.editable ? draft : undefined}
        draftStorageError={draftStorageError}
        onDraftStateChange={readerRepo ? undefined : onDraftStateChange}
        externalModifiedAt={externalModifiedAt}
        navigationRef={navigationRef}
        status={
          reading.query.isError ? (
            <div className="space-y-2">
              <p role="alert" className="text-sm text-destructive">
                {reading.query.error instanceof Error ? reading.query.error.message : 'Unable to open document.'}
              </p>
              <Button size="sm" variant="outline" onClick={() => void reading.query.refetch()}>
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
  );
}
