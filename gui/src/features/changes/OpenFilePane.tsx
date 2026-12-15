import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { apiFetch } from '../../lib/api/client.js';
import { perfMark } from '../../lib/perfMarks.js';
import { safeCopyToClipboard } from '../../lib/clipboard.js';
import { cn } from '../../lib/utils.js';
import type { LineRange } from '../board/lineNotes.js';
import type { RepoFile } from '../workspace-shell/openRequests.js';
import { LineNoteRecoveryWithoutDiff } from './LineNoteRecovery.js';
import { DiffErrorBoundary } from './DiffErrorBoundary.js';
import { PluggableDiffViewer } from './PluggableDiffViewer.js';
import { prepareReviewDiff } from './reviewDiff.js';
import type { DiffViewMode } from '../cockpit/cockpitStore.js';
import { disposeChangesetModelsAfterEditors } from './utils/changesetModelStore.js';
import { omittedNotice } from './utils/omittedContent.js';
import type { RawAstSymbol } from './utils/changesetSymbolIndex.js';

const MonacoFileViewer = lazy(() => import('./adapters/MonacoFileViewer.js').then((module) => ({ default: module.MonacoFileViewer })));

export interface FileDiff {
  diff: string;
  fileContent?: string;
  originalContent?: string;
  symbols?: RawAstSymbol[];
  contentOmitted?: 'binary' | 'too-large';
  diffOmitted?: boolean;
}

/** An open file, as the tabs and the pane know it. `jump` grows with every request to show it, so asking for the same line twice still scrolls. */
export interface OpenFile extends RepoFile {
  line?: number;
  jump: number;
  /** Opened by name (a link, a definition jump) rather than from the tree, so it stays open while unlisted. */
  pinned: boolean;
}

export const fileKey = (repoName: string, file: string) => `${repoName}\0${file}`;
const sameFile = (a: RepoFile | null | undefined, b: RepoFile | null | undefined) => Boolean(a && b && a.repoName === b.repoName && a.file === b.file);

interface OpenFilePaneProps {
  base: string;
  workspace: string;
  draftWorkspace: string;
  legacyDraftWorkspace: string;
  file: OpenFile;
  /** The pane on screen. The others stay mounted, out of sight and out of the keyboard's way, so each keeps its scroll, its line and its place in the change. */
  visible: boolean;
  /** The Review window is open: the others stop asking for their file until they are shown again. */
  active: boolean;
  /** Changes when the file's listing entry does, so the pane reads it again. */
  version: string;
  defaultEditor?: string | null;
  viewMode: DiffViewMode;
  onToggleViewMode: () => void;
  onNextFile?: () => void;
  onPrevFile?: () => void;
  onOpenDefinition: (repoName: string, filePath: string, line?: number) => void;
  onAskAI?: (message: string, onSaved?: () => void) => Promise<boolean>;
  onAskInCLI?: (path: string, range: LineRange) => void | Promise<unknown>;
  showToast?: (message: string, type?: 'success' | 'error' | 'info') => void;
  /** Tells what the file turned out to be: its diff (empty for a file with no change), or null while there is nothing to say. */
  onDiff: (key: string, diff: string | null) => void;
  onRetry: () => void;
}

/** One open file: reads its diff, shows it (or the file itself when nothing changed), and keeps everything the viewer holds while hidden. */
export function OpenFilePane({ base, workspace, draftWorkspace, legacyDraftWorkspace, file, visible, active, version, defaultEditor, viewMode, onToggleViewMode, onNextFile, onPrevFile, onOpenDefinition, onAskAI, onAskInCLI, showToast, onDiff, onRetry }: OpenFilePaneProps) {
  const [diff, setDiff] = useState<{ target: RepoFile; data: FileDiff; revision: string } | null>(null);
  const [error, setError] = useState('');
  const key = fileKey(file.repoName, file.file);
  const reportRef = useRef(onDiff);
  useEffect(() => { reportRef.current = onDiff; });

  useEffect(() => {
    if (!active || !visible) return;
    const controller = new AbortController();
    const { signal } = controller;
    void apiFetch<FileDiff>(`${base}/changes/diff?${new URLSearchParams({ repo: file.repoName, file: file.file })}`, { signal })
      .then((result) => prepareReviewDiff(result, signal))
      .then((loaded) => {
        if (signal.aborted || !loaded) return;
        const result = loaded.data;
        perfMark('cs:diff-ready', { panel: 'code', repo: file.repoName, file: file.file });
        setError('');
        const target = { repoName: file.repoName, repoPath: file.repoPath, file: file.file };
        setDiff((previous) => (previous && sameFile(previous.target, target) && previous.data.diff === result.diff && previous.data.fileContent === result.fileContent && previous.data.originalContent === result.originalContent ? previous : { target, ...loaded }));
        reportRef.current(key, result.diff ?? '');
      })
      .catch((failure) => { if (!signal.aborted) setError(failure instanceof Error ? failure.message : 'Could not open the file.'); });
    return () => controller.abort();
  }, [active, visible, base, file.repoName, file.file, file.repoPath, version, key]);

  // The editor's models belong to the file; they go when its tab is closed.
  useEffect(() => {
    const owned = { repoName: file.repoName, file: file.file, repoPath: file.repoPath };
    return () => disposeChangesetModelsAfterEditors([owned]);
  }, [file.repoName, file.file, file.repoPath]);

  const fileName = file.file.split('/').at(-1) ?? file.file;
  const shown = diff?.data ?? null;
  const notice = omittedNotice(shown && (shown.contentOmitted || shown.diffOmitted) ? { content: shown.contentOmitted, diff: shown.diffOmitted } : undefined);

  return (
    <div
      data-open-file={file.file}
      data-open-file-repo={file.repoName}
      data-visible={visible ? 'true' : 'false'}
      inert={visible ? undefined : true}
      tabIndex={-1}
      className={cn('absolute inset-0 flex min-h-0 min-w-0 flex-col outline-hidden', !visible && 'pointer-events-none invisible')}
    >
      {error ? (
        <p role="alert" className="p-3 text-xs text-destructive">
          {error} <button type="button" className="underline" onClick={onRetry}>Retry</button>
        </p>
      ) : !shown ? (
        <p role="status" className="flex items-center gap-1.5 p-3 text-xs text-muted-foreground"><Loader2 className="size-3 animate-spin" aria-hidden="true" />Opening {fileName}…</p>
      ) : (
        <>
          {!shown.diff && diff && (
            <LineNoteRecoveryWithoutDiff workspace={draftWorkspace} legacyWorkspace={legacyDraftWorkspace}
              file={{ repo: file.repoPath || file.repoName, path: file.file }} revision={diff.revision} />
          )}
          {notice && <p role="note" className="shrink-0 border-b border-border bg-muted/30 px-3 py-1.5 text-xs text-muted-foreground">{notice}</p>}
          {shown.diff && !shown.diffOmitted && !file.lineNoteId ? (
            <DiffErrorBoundary key={`${workspace}/${file.repoName}/${file.file}`} filePath={file.file} fallbackContent={shown.diff}>
              <PluggableDiffViewer
                filePath={file.file}
                repoName={file.repoName}
                repoPath={file.repoPath}
                patchText={shown.diff}
                draftWorkspace={draftWorkspace}
                legacyDraftWorkspace={legacyDraftWorkspace}
                draftRevision={diff?.revision}
                fullFileContent={shown.fileContent}
                fullOriginalContent={shown.originalContent}
                preExtractedSymbols={shown.symbols}
                defaultEditor={defaultEditor}
                viewMode={viewMode}
                onToggleViewMode={onToggleViewMode}
                initialTargetLine={file.line}
                fillContainer
                onOpenFile={onOpenDefinition}
                onSelectSymbol={(symbol) => onOpenDefinition(symbol.repoName, symbol.filePath, symbol.lineNumber)}
                onNextFile={onNextFile}
                onPrevFile={onPrevFile}
                showToast={showToast}
                onRequestRefine={async (hunk, feedback, onSaved) => {
                  const where = `${file.repoName}/${file.file} at line ${hunk.startLineModified}`;
                  const prompt = [`Regarding ${where}.`, feedback, 'Selected diff hunk:', hunk.patchHeader, ...hunk.lines].join('\n');
                  if (onAskAI && await onAskAI(prompt, onSaved)) return;
                  if (!await safeCopyToClipboard(prompt)) throw new Error('Could not copy the request. Check clipboard permissions.');
                  onSaved();
                  showToast?.(onAskAI ? 'No AI session is open to take it, so the request is copied. Paste it into a session.' : 'Request copied. Paste it into the CLI chat.', onAskAI ? 'info' : 'success');
                }}
              />
            </DiffErrorBoundary>
          ) : shown.fileContent !== undefined ? (
            <div className="min-h-0 flex-1">
              <Suspense fallback={<p role="status" className="p-3 text-xs text-muted-foreground">Opening the viewer…</p>}>
                <MonacoFileViewer filePath={file.file} repoName={file.repoName} repoPath={file.repoPath}
                  notesWorkspaceId={workspace} active={active && visible} openNoteId={file.lineNoteId} onAskInCLI={onAskInCLI} content={shown.fileContent} targetLine={file.line} jumpKey={file.jump} onOpenFile={onOpenDefinition} />
              </Suspense>
            </div>
          ) : !notice ? (
            <p className="p-3 text-xs text-muted-foreground">This file is empty.</p>
          ) : null}
        </>
      )}
    </div>
  );
}
