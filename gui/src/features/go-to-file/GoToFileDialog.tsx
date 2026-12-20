import {
  useCallback,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { RefreshCw, Search, X } from 'lucide-react';
import { IconButton, Spinner } from '../../design/index.js';
import { cn } from '../../lib/utils.js';
import { visibleMatch } from '../changes/visibleMatch.js';
import { useCachedPrData, useGoToFileList, useVisibleFileFacts } from './goToFileData.js';
import {
  fileNameOf,
  folderOf,
  formatFactLine,
  parseGoToQuery,
  rankFiles,
  readRecentFiles,
  recordRecentFile,
  splitHighlighted,
  type GoToFileEntry,
  type TextRange,
} from './goToFileModel.js';
import './goToFile.css';

/** Overlays, menus, dialogs, and editor find boxes where Ctrl+P must stand down. */
const BLOCKING_OVERLAY =
  'dialog[open], [role="dialog"], [role="alertdialog"], [role="menu"], [data-slot$="dialog-popup"], [data-slot="sheet-popup"]:not([data-closed]), [data-slot="menu-popup"], [data-slot="popover-popup"], [data-slot="select-popup"], .find-widget.visible';

function isGoToFileKey(event: KeyboardEvent): boolean {
  if (event.repeat || event.isComposing) return false;
  if (event.altKey || event.shiftKey) return false;
  if (event.ctrlKey === event.metaKey) return false;
  return event.key.toLowerCase() === 'p';
}

function isInsideTerminalOrEditorFind(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  if (target.classList.contains('xterm-helper-textarea') || target.closest('.xterm')) return true;
  if (target.closest('.find-widget')) return true;
  return false;
}

function restoreFocus(element: HTMLElement | null): void {
  if (!element || !element.isConnected) return;
  if (element.closest('[inert], [hidden]') || element.hasAttribute('disabled')) return;
  element.focus({ preventScroll: true });
}

function HighlightedText({ text, ranges }: { text: string; ranges: readonly TextRange[] }) {
  const segments = splitHighlighted(text, ranges);
  return (
    <>
      {segments.map((segment, index) =>
        segment.matched ? (
          <strong key={index} className="font-bold text-foreground">
            {segment.text}
          </strong>
        ) : (
          <span key={index}>{segment.text}</span>
        ),
      )}
    </>
  );
}

export interface GoToFileChoice {
  repo: string;
  path: string;
  line?: number;
  opener: HTMLElement | null;
}

export interface GoToFileDialogProps {
  workspaceId: string;
  /** Incremented by external triggers (such as the PR Code tab search icon) to open this dialog. */
  openRequestSeq?: number;
  /** Currently open file in Code window or PR view, used for `:N` jumps. */
  openFileTarget: GoToFileEntry | null;
  /** Called when the user selects a file or `:N` line target. */
  onChoose: (choice: GoToFileChoice) => void;
}

/**
 * Workspace-level "Go to file" (Ctrl+P / Cmd+P) dialog.
 * Mounted once from WorkspacesPage for the active workspace (keyed by workspaceId).
 */
export function GoToFileDialog({
  workspaceId,
  openRequestSeq = 0,
  openFileTarget,
  onChoose,
}: GoToFileDialogProps) {
  const anchorRef = useRef<HTMLSpanElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const handledOpenSeqRef = useRef(openRequestSeq);

  const [open, setOpen] = useState(false);
  // True from opening until the first rows have cascaded in, so rows that come while typing appear without it.
  const [fresh, setFresh] = useState(false);
  const [query, setQuery] = useState('');
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [recent, setRecent] = useState<GoToFileEntry[]>(() => readRecentFiles(workspaceId));
  const [visibleKeys, setVisibleKeys] = useState<Set<string>>(() => new Set());

  const listboxId = useId();

  const openDialog = useCallback(() => {
    openerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setRecent(readRecentFiles(workspaceId));
    setQuery('');
    setSelectedKey(null);
    setVisibleKeys(new Set());
    setFresh(true);
    setOpen(true);
  }, [workspaceId]);

  const closeAndRestoreFocus = useCallback(() => {
    const opener = openerRef.current;
    openerRef.current = null;
    setOpen(false);
    requestAnimationFrame(() => restoreFocus(opener));
  }, []);

  // External open trigger (PR view Code tab search icon button)
  useEffect(() => {
    if (openRequestSeq === handledOpenSeqRef.current) return;
    handledOpenSeqRef.current = openRequestSeq;
    if (!open) openDialog();
  }, [openRequestSeq, open, openDialog]);

  // Focus input on open
  useLayoutEffect(() => {
    if (!open) return;
    inputRef.current?.focus({ preventScroll: true });
  }, [open]);

  // Window keyboard listener for Ctrl+P / Cmd+P and Escape while open
  const onWindowKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (open) {
      if (isGoToFileKey(event)) {
        event.preventDefault();
        closeAndRestoreFocus();
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        closeAndRestoreFocus();
      }
      return;
    }

    if (!isGoToFileKey(event)) return;
    if (event.defaultPrevented) return;
    if (anchorRef.current?.parentElement?.closest('[inert], [hidden]')) return;
    if (isInsideTerminalOrEditorFind(event.target)) return;
    if (visibleMatch(BLOCKING_OVERLAY)) return;

    event.preventDefault();
    openDialog();
  });

  useEffect(() => {
    const listener = (event: KeyboardEvent) => onWindowKeyDown(event);
    window.addEventListener('keydown', listener, true);
    return () => window.removeEventListener('keydown', listener, true);
  }, []);

  // File list is loaded only once the dialog opens (React Query, staleTime 60s, retry false)
  const listQuery = useGoToFileList(workspaceId, open);
  const prData = useCachedPrData(workspaceId, open);

  const parsed = useMemo(() => parseGoToQuery(query), [query]);

  const rows = useMemo(() => {
    if (parsed.mode !== 'files') return [];
    const files = listQuery.data?.files ?? [];
    return rankFiles(files, parsed.query, {
      recent,
      openPrKeys: prData.openPrKeys,
      openPrFiles: prData.openPrFiles,
    });
  }, [parsed, listQuery.data?.files, recent, prData.openPrKeys, prData.openPrFiles]);

  // Keep user's selection stable across incoming file/fact updates without reset useEffects
  const activeIndex = useMemo(() => {
    if (parsed.mode === 'line') return openFileTarget ? 0 : -1;
    if (rows.length === 0) return -1;
    if (selectedKey !== null) {
      const found = rows.findIndex((r) => r.key === selectedKey);
      if (found >= 0) return found;
    }
    return 0;
  }, [parsed.mode, openFileTarget, rows, selectedKey]);

  const activeOptionId = activeIndex >= 0 ? `${listboxId}-opt-${activeIndex}` : undefined;

  // Scroll highlighted row into view
  useEffect(() => {
    if (!open || activeIndex < 0) return;
    document.getElementById(`${listboxId}-opt-${activeIndex}`)?.scrollIntoView({ block: 'nearest' });
  }, [open, activeIndex, listboxId]);

  // Observe viewport-visible rows inside the listbox so facts are loaded only for visible rows
  const rowKeysSignature = useMemo(() => rows.map((r) => r.key).join('\n'), [rows]);
  useEffect(() => {
    if (!open || parsed.mode !== 'files') {
      setVisibleKeys((prev) => (prev.size === 0 ? prev : new Set()));
      return undefined;
    }
    const container = listRef.current;
    if (!container) return undefined;

    const optionNodes = Array.from(container.querySelectorAll<HTMLElement>('[data-file-key]'));
    if (optionNodes.length === 0) {
      setVisibleKeys((prev) => (prev.size === 0 ? prev : new Set()));
      return undefined;
    }

    if (typeof IntersectionObserver === 'undefined') {
      setVisibleKeys(new Set(optionNodes.slice(0, 20).map((n) => n.dataset.fileKey ?? '').filter(Boolean)));
      return undefined;
    }

    const visible = new Set<string>();
    const observer = new IntersectionObserver(
      (entries) => {
        let changed = false;
        for (const entry of entries) {
          const key = (entry.target as HTMLElement).dataset.fileKey;
          if (!key) continue;
          if (entry.isIntersecting) {
            if (!visible.has(key)) {
              visible.add(key);
              changed = true;
            }
          } else if (visible.delete(key)) {
            changed = true;
          }
        }
        if (changed) setVisibleKeys(new Set(visible));
      },
      { root: container, threshold: 0 },
    );

    for (const node of optionNodes) observer.observe(node);
    return () => observer.disconnect();
  }, [open, parsed.mode, rowKeysSignature]);

  const visibleEntries = useMemo(() => {
    if (!open || parsed.mode !== 'files' || visibleKeys.size === 0) return [];
    const out: GoToFileEntry[] = [];
    for (const row of rows) {
      if (visibleKeys.has(row.key)) out.push(row.entry);
    }
    return out;
  }, [open, parsed.mode, rows, visibleKeys]);

  const { getFact } = useVisibleFileFacts(
    workspaceId,
    open && parsed.mode === 'files',
    visibleEntries,
    parsed.mode === 'files' ? parsed.query : '',
  );

  const commitChoice = useCallback(
    (entry: GoToFileEntry, line?: number) => {
      const opener = openerRef.current;
      openerRef.current = null;
      setRecent(recordRecentFile(workspaceId, entry));
      setOpen(false);
      onChoose({ repo: entry.repo, path: entry.path, line, opener });
    },
    [workspaceId, onChoose],
  );

  const chooseActive = useCallback(() => {
    if (parsed.mode === 'line') {
      if (!openFileTarget || parsed.line === null) return;
      const opener = openerRef.current;
      openerRef.current = null;
      setOpen(false);
      onChoose({ repo: openFileTarget.repo, path: openFileTarget.path, line: parsed.line, opener });
      return;
    }
    const row = activeIndex >= 0 ? rows[activeIndex] : undefined;
    if (!row) return;
    commitChoice(row.entry, parsed.line ?? undefined);
  }, [parsed, openFileTarget, activeIndex, rows, commitChoice, onChoose]);

  const handleInputKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (parsed.mode !== 'files' || rows.length === 0) return;
      const delta = event.key === 'ArrowDown' ? 1 : -1;
      const next = (activeIndex + delta + rows.length) % rows.length;
      const nextRow = rows[next];
      if (nextRow) setSelectedKey(nextRow.key);
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      chooseActive();
    }
  };

  // Tab and Shift+Tab go round the dialog's own controls, never to the page behind it.
  const keepFocusInside = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Tab') return;
    const focusable = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('input, button, [href], [tabindex]:not([tabindex="-1"])'))
      .filter((el) => !el.hasAttribute('disabled'));
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (!first || !last) return;
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  };

  const anchor = <span ref={anchorRef} hidden aria-hidden="true" />;
  if (!open || typeof document === 'undefined') return anchor;

  const data = listQuery.data;

  return (
    <>
      {anchor}
      {createPortal(
        <div className="fixed inset-0 z-50 flex items-start justify-center px-3 pt-[min(60px,8vh)]">
          <div
            aria-hidden="true"
            className="goto-veil fixed inset-0 bg-background/60 backdrop-blur-[2px]"
            onClick={closeAndRestoreFocus}
          />
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Go to file"
            data-testid="go-to-file-dialog"
            onKeyDown={keepFocusInside}
            className="goto-panel relative z-10 flex w-[min(720px,calc(100vw-24px))] max-w-full flex-col overflow-hidden rounded-xl border border-border bg-popover text-popover-foreground shadow-2xl"
          >
            {/* Search row */}
            <div className="goto-search flex items-center gap-2.5 border-b border-border px-4 py-2.5 has-[input:focus-visible]:ring-2 has-[input:focus-visible]:ring-inset has-[input:focus-visible]:ring-ring">
              <Search className="goto-search-icon size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
              <input
                ref={inputRef}
                type="text"
                value={query}
                onChange={(event) => {
                  setQuery(event.target.value);
                  setSelectedKey(null);
                }}
                onKeyDown={handleInputKeyDown}
                role="combobox"
                aria-expanded="true"
                aria-controls={listboxId}
                aria-autocomplete="list"
                aria-activedescendant={activeOptionId}
                aria-label="Go to file"
                placeholder="File name, or : and a line number"
                className="min-h-8 min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground"
              />
              <IconButton label="Close" icon={<X />} onClick={closeAndRestoreFocus} />
            </div>

            {/* Truncation and per-repo listing problem notices */}
            {data?.truncated && (
              <p className="border-b border-border/60 bg-muted/40 px-4 py-1.5 text-xs text-muted-foreground">
                Only the first 50,000 files are listed.
              </p>
            )}
            {data && data.problems.length > 0 && (
              <div className="space-y-0.5 border-b border-border/60 bg-muted/40 px-4 py-1.5">
                {data.problems.map((item) => (
                  <p key={item.repo} className="truncate text-xs text-muted-foreground" title={`${item.repo}: ${item.problem}`}>
                    <span className="font-medium text-foreground">{item.repo}</span>: {item.problem}
                  </p>
                ))}
              </div>
            )}

            {/* Status / Listbox */}
            {parsed.mode === 'files' && listQuery.isPending && !data ? (
              <div role="status" className="flex items-center gap-2 px-4 py-5 text-sm text-muted-foreground">
                <Spinner role="presentation" aria-hidden="true" className="size-4" />
                <span>Listing files…</span>
              </div>
            ) : parsed.mode === 'files' && listQuery.isError && !data ? (
              <div role="alert" className="flex items-center gap-2 px-4 py-4 text-sm text-foreground">
                <p className="min-w-0 flex-1 break-words text-sm text-destructive">{listQuery.error.message}</p>
                <IconButton label="Retry" icon={<RefreshCw />} onClick={() => void listQuery.refetch()} />
              </div>
            ) : (
              <div
                ref={listRef}
                id={listboxId}
                role="listbox"
                aria-label="Files"
                className="goto-list max-h-[min(430px,65vh)] overflow-y-auto overflow-x-hidden"
                data-fresh={fresh || undefined}
                onAnimationEnd={(event) => { if (event.animationName === 'goto-row' && event.target !== event.currentTarget && !(event.target as Element).nextElementSibling) setFresh(false); }}
              >
                {parsed.mode === 'line' ? (
                  openFileTarget ? (
                    <div
                      id={`${listboxId}-opt-0`}
                      role="option"
                      aria-selected="true"
                      title={`${openFileTarget.repo}/${openFileTarget.path}`}
                      onClick={chooseActive}
                      className="flex min-h-8 cursor-pointer flex-col justify-center bg-accent px-4 py-2 text-left"
                    >
                      <span className="truncate text-sm font-semibold text-foreground">
                        Go to line {parsed.line ?? '…'}
                      </span>
                      <span className="flex min-w-0 items-center text-xs text-muted-foreground">
                        <span className="shrink-0">{openFileTarget.repo}</span>
                        <span aria-hidden="true" className="shrink-0">&nbsp;·&nbsp;</span>
                        <span className="min-w-0 truncate text-left [direction:rtl]">
                          <bdi>{openFileTarget.path}</bdi>
                        </span>
                      </span>
                    </div>
                  ) : (
                    <div
                      role="option"
                      aria-selected="false"
                      aria-disabled="true"
                      className="flex min-h-8 items-center px-4 py-2.5 text-sm text-muted-foreground"
                    >
                      Open a file first.
                    </div>
                  )
                ) : rows.length === 0 ? (
                  <p className="px-4 py-4 text-sm text-muted-foreground">No file has this name.</p>
                ) : (
                  rows.map((row, index) => {
                    const selected = index === activeIndex;
                    const name = fileNameOf(row.entry.path);
                    const folder = folderOf(row.entry.path);
                    const prMeta = prData.metaByKey.get(row.key);
                    const factText = formatFactLine(getFact(row.entry));
                    const hasRight = Boolean(prMeta || factText);

                    return (
                      <div
                        key={row.key}
                        id={`${listboxId}-opt-${index}`}
                        role="option"
                        aria-selected={selected}
                        data-file-key={row.key}
                        title={`${row.entry.repo}/${row.entry.path}`}
                        onMouseMove={() => {
                          if (selectedKey !== row.key) setSelectedKey(row.key);
                        }}
                        onClick={() => commitChoice(row.entry, parsed.line ?? undefined)}
                        className={cn(
                          'flex min-h-8 w-full cursor-pointer flex-col gap-1 border-t border-border/60 px-4 py-2 text-left transition-colors duration-100 first:border-t-0 sm:grid sm:grid-cols-[minmax(0,1fr)_minmax(0,1.5fr)] sm:items-start sm:gap-3.5',
                          selected ? 'bg-accent text-accent-foreground' : 'hover:bg-accent/60',
                        )}
                      >
                        <span className="min-w-0">
                          <span className="block truncate text-sm font-medium text-foreground">
                            <HighlightedText text={name} ranges={row.nameRanges} />
                            {parsed.line !== null && (
                              <span className="ml-1 font-mono text-xs font-normal text-muted-foreground">:{parsed.line}</span>
                            )}
                          </span>
                          <span className="flex min-w-0 items-center text-xs text-muted-foreground">
                            <span className="shrink-0">
                              <HighlightedText text={row.entry.repo} ranges={row.repoRanges} />
                            </span>
                            {folder && (
                              <>
                                <span aria-hidden="true" className="shrink-0">&nbsp;·&nbsp;</span>
                                <span className="min-w-0 truncate text-left [direction:rtl]">
                                  <bdi>
                                    <HighlightedText text={folder} ranges={row.folderRanges} />
                                  </bdi>
                                </span>
                              </>
                            )}
                          </span>
                        </span>

                        {hasRight && (
                          <span className="flex min-w-0 flex-wrap items-center content-start gap-1">
                            {prMeta && (
                              <span className="inline-flex items-center gap-1 whitespace-nowrap rounded-sm border border-border px-1.5 text-xs text-foreground">
                                <span>#{prMeta.number}</span>
                                <span className="font-mono text-success-foreground">+{prMeta.additions}</span>
                                <span className="font-mono text-destructive">−{prMeta.deletions}</span>
                              </span>
                            )}
                            {prMeta && prMeta.comments > 0 && (
                              <span className="whitespace-nowrap rounded-sm bg-warning/15 px-1.5 text-xs text-warning-foreground">
                                {prMeta.comments} {prMeta.comments === 1 ? 'comment' : 'comments'}
                              </span>
                            )}
                            {factText && (
                              <span className="w-full truncate text-xs text-muted-foreground">{factText}</span>
                            )}
                          </span>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            )}

            {/* Footer hint */}
            <p className="border-t border-border/60 px-4 py-2 text-xs text-muted-foreground">
              ↑↓ to choose · Enter to open · <strong className="font-semibold text-foreground">:</strong> a line in the open file · Esc to close
            </p>
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}
