import { lineNotesRefetchInterval, type LineRange, type LineNote } from '../../lib/content/lineNotes.js';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type UIEvent } from 'react';
import { createPortal } from 'react-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import {
  Check,
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  Code2,
  Copy,
  Download,
  Eye,
  Maximize2,
  Minimize2,
  MoreHorizontal,
  PanelRight,
  Pin,
  SquareArrowOutUpRight,
  Terminal,
  X,
} from 'lucide-react';

import type { MarkdownDocumentLinks } from '../../components/ChatMarkdown.js';
import { Button, Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from '../../design/index.js';
import { safeCopyToClipboard, copyPictureToClipboard } from '../../lib/clipboard.js';
import { apiFetch } from '../../lib/api/client.js';
import { useEventBusConnected } from '../../lib/api/useAppEventBus.js';
import { cn } from '../../lib/utils.js';
import type { DiffViewMode } from '../changes/types.js';
import type { DocumentPreviewData } from '../documents/DocumentPreview.js';
import { DocumentViewer } from '../documents/DocumentViewer.js';
import { artifactAuthorLabel, artifactEditedLabel, artifactFullCalendarDate } from '../documents/artifactAuthor.js';
import { ESCAPE_MESSAGE } from '../../lib/content/previewPolicy.js';
import { DiagramFixContext, DiagramFullScreenContext } from '../../components/diagramFixContext.js';
import { askCard, fileAskCard, type AskLine } from '../../lib/content/askText.js';
import { diagramFixRequest, isQuestionFile } from './questionsArea.js';
import { ChatMarkdown } from '../../components/ChatMarkdown.js';
import { isKnowledgeFile } from '../knowledge/knowledgeIndex.js';
import { BoardKnowledge } from './BoardKnowledge.js';
import { documentFileUrl, type ReaderTarget } from './boardActions.js';
import { isPicturePath } from './boardLayout.js';
import { LARGE_DOCUMENT_WINDOW, LARGE_WINDOW, type ReaderLayout } from './boardReaderLayout.js';
import { ReaderPage } from '../documents/ReaderPage.js';
import { VideoReviewer } from '../video/VideoReviewer.js';
import { isVideoPath } from '../video/videoTime.js';
import { isCodeWindowOpen } from '../workspace-shell/codeWindowOpen.js';
import { workspaceMenuPath } from '../workspace-shell/destinations.js';
import { findOpenerTarget, openInAppBrowser, useCodeWindowOpen, type OpenerTarget } from '../workspace-shell/openRequests.js';
import { toggleArtifactPin, useWorkspacePins } from '../workspace-shell/pinStore.js';
import { useDockRect } from '../../lib/places/dockPlacement.js';

/** How many frames the reader keeps trying to take the keyboard: something that is closing (a dialog) may hold it back for a moment. */
const FOCUS_FRAMES = 30;
const READER_SCROLL = '[data-document-scroll]';
const READER_SCROLL_INTENT = 'board-reader-scroll-intent';

/**
 * A file of the workspace, or a source document, read over the board or beside it, so the board stays in sight: the app's own
 * document viewer (Markdown, HTML in its sandboxed frame, PDFs and pictures, with their downloads). By default it is a large
 * window over the board, centred with the board dimmed but visible all round
 * it; "Side by side" docks it beside the canvas instead (the viewer's choice, kept by boardReaderLayout), and "Large" brings the
 * window back. A file is read by the request the documents panel makes; a source document by the work route that reads it
 * through the storage port, as the rest of the app does, and not from the folder. Its one quiet header line has the title of what
 * was opened, its path under it, a "More actions" menu (the layout, a new window, the source of a page, copy and download)
 * and Close. It takes the keyboard when it opens, shows something else, or comes to cover the canvas (which then cannot keep it);
 * closing it, with those, with a press outside it (BoardSection) or with Escape (BoardSection; and from the page of an HTML
 * document, whose frame says so), gives the keyboard back to what opened it. An HTML page or a PDF takes all the height of
 * the window, and scrolls on its own.
 * `request` grows with every opening, so opening what is already shown still counts. Nothing of the document is put in the
 * board's own page: the viewer draws it, and HTML stays in its sandboxed frame.
 */
export function BoardReader({
  active = true,
  workspaceId,
  workspacePath,
  target,
  request,
  layout,
  onLayout,
  covers,
  width,
  onClose,
  onOpenFile,
  back,
  trailId = 0,
  restoreFocus,
  onNext,
  onPrevious,
  nextTitle,
  previousTitle,
  indexInfo,
  onAskInCLI,
  readOnly = false,
}: {
  /** Whether the board section is currently active and visible. */
  active?: boolean;
  workspaceId: string;
  workspacePath?: string;
  target: ReaderTarget;
  request: number;
  /** A large window over the board, or docked beside it. */
  layout: ReaderLayout;
  onLayout: (layout: ReaderLayout) => void;
  /** The section has no room beside the canvas for a docked reader, which then covers it. (The large window covers the canvas whatever the room.) */
  covers: boolean;
  width: number;
  onClose: () => void;
  /** A link in the document to another file of the workspace. */
  onOpenFile: (path: string, line?: number, root?: string, opener?: HTMLElement | null) => void;
  /** Where Back returns to (its name), when the reader followed something from inside itself. */
  back?: { label: string; onBack: () => void };
  /** A monotonic id for the trail: another trail starts clean with its own id. */
  trailId?: number;
  /** When Back returned to an earlier document, re-focus the link/button that opened the trail step. */
  restoreFocus?: { request: number; target: OpenerTarget | null } | null;
  onNext?: () => void;
  onPrevious?: () => void;
  nextTitle?: string;
  previousTitle?: string;
  indexInfo?: { current: number; total: number };
  onAskInCLI?: (context: string | AskLine, range?: LineRange) => void | Promise<unknown>;
  readOnly?: boolean;
}) {
  const codeOpen = useCodeWindowOpen(workspaceId);
  const navigate = useNavigate();
  const pins = useWorkspacePins(workspaceId);
  const title = useRef<HTMLHeadingElement>(null);
  /** What the reader is drawn in, directly in the section's row: the dimmed board behind the window, or nothing when docked. */
  const panel = useRef<HTMLDivElement>(null);
  const [slot, setSlot] = useState<HTMLDivElement | null>(null);
  const rect = useDockRect(slot);
  const portalHost = slot?.closest<HTMLElement>('[data-board-pane]') ?? null;
  const large = layout === 'large';
  // The canvas is out of reach, under the reader: in the window, and where the dock covers it.
  const covering = large || covers;
  const { path, source, repo } = target;
  const fixDiagram = useMemo(() => !readOnly && !source && !repo && isQuestionFile(path) && onAskInCLI
    ? (error: string) => onAskInCLI({
      line: `Regarding ${diagramFixRequest({ path, question: target.title, heading: target.heading }, error)}: `,
      preserveFocus: true,
    })
    : undefined, [readOnly, source, repo, path, onAskInCLI, target.title, target.heading]);
  // Knowledge is read as entries, not as a document: the target says so, and so does a link to the knowledge file of the workspace
  const isKnowledge = Boolean(target.knowledge) || (!source && !repo && !target.commit && isKnowledgeFile(path, workspacePath));
  const shownTitle = isKnowledge ? 'Knowledge' : target.title;
  // What is open: a source document, or a file. (A commit opens in the Code window.)
  const open = isKnowledge ? 'knowledge' : source ? `source:${source}` : `file:${repo?.name ?? ''}:${path}`;
  const documentWindow = !isKnowledge && (Boolean(source) || !isPicturePath(path));
  const largeWindow = documentWindow ? LARGE_DOCUMENT_WINDOW : LARGE_WINDOW;
  const isHtml = !source && !isKnowledge && (path.toLowerCase().endsWith('.html') || path.toLowerCase().endsWith('.htm'));
  const isVideo = !source && !isKnowledge && isVideoPath(path);
  const [viewLink, setViewLink] = useState<{ open: string; url: string } | null>(null);
  const activeViewUrl = viewLink?.open === open ? viewLink.url : null;
  const handleViewUrlReady = useCallback((url: string) => {
    setViewLink({ open, url });
  }, [open]);

  const preview = useQuery({
    queryKey: ['board-reader', workspaceId, open],
    queryFn: async ({ signal }): Promise<DocumentPreviewData> => {
      const base = `/api/workspace/${encodeURIComponent(workspaceId)}`;
      if (!source) {
        const metaParam = isHtml || isVideo ? '&meta=1' : '';
        return apiFetch<DocumentPreviewData>(
          `${base}/documents/preview?name=${encodeURIComponent(path)}${metaParam}${repo ? `&repo=${encodeURIComponent(repo.name)}` : ''}`,
          { signal },
        );
      }
      const read = await apiFetch<{ content?: string; modifiedAt?: string; author?: string; updatedBy?: string }>(
        `${base}/work/documents/${encodeURIComponent(source)}`,
        { signal },
      );
      if (read.content === undefined) throw new Error('This source document is a link, not text.');
      return {
        name: path,
        kind: 'markdown',
        content: read.content,
        ...(read.modifiedAt ? { modifiedAt: read.modifiedAt } : {}),
        ...(read.author ? { author: read.author } : {}),
        ...(read.updatedBy ? { updatedBy: read.updatedBy } : {}),
      };
    },
    enabled: active && !isKnowledge,
    staleTime: 0,
    refetchInterval: active ? 5000 : false,
    retry: false,
  });
  const data = preview.data ?? null;
  const queryClient = useQueryClient();
  const busConnected = useEventBusConnected();
  const lineNotes = useQuery({
    queryKey: ['line-notes', workspaceId],
    queryFn: () => apiFetch<{ notes: LineNote[] }>(`/api/workspace/${encodeURIComponent(workspaceId)}/line-notes`),
    enabled: active && !isHtml && !isVideo && !isKnowledge,
    refetchInterval: lineNotesRefetchInterval(active && !isHtml && !isVideo && !isKnowledge, busConnected),
  });
  const notes = preview.isError ? [] : lineNotes.data?.notes?.filter(n => n.path === path && (n.repo ?? '') === (repo?.name ?? '')) ?? [];
  const askLines = useCallback((range: LineRange) => {
    onAskInCLI?.(repo ? `${repo.name}/${path}` : path, range);
  }, [onAskInCLI, repo, path]);
  const finishNote = useCallback(async (id: string) => {
    await apiFetch(`/api/workspace/${encodeURIComponent(workspaceId)}/line-notes/${encodeURIComponent(id)}/done`, { method: 'POST' });
    queryClient.setQueryData<{ notes: LineNote[] }>(['line-notes', workspaceId], old => old ? { notes: old.notes.filter(n => n.id !== id) } : old);
    void queryClient.invalidateQueries({ queryKey: ['line-notes', workspaceId] });
  }, [workspaceId, queryClient]);

  const [maximized, setMaximized] = useState(false);
  const fullscreenToggleRef = useRef<HTMLButtonElement>(null);
  const pendingFullscreenFocus = useRef(false);
  // What each place of the trail was left as: a page's raw choice, and the scroll. Another trail starts clean.
  const [placeUi, setPlaceUi] = useState<{ trailId: number | undefined; places: Record<string, { file: string | null; mode: DiffViewMode | null; raw: boolean; top?: number }> }>({ trailId, places: {} });
  if (placeUi.trailId !== trailId) setPlaceUi({ trailId, places: {} });
  const place = placeUi.places[open];
  const changePlace = useCallback((key: string, change: Partial<{ file: string | null; mode: DiffViewMode | null; raw: boolean; top?: number }>) => {
    setPlaceUi((prev) => ({ ...prev, places: { ...prev.places, [key]: { ...(prev.places[key] ?? { file: null, mode: null, raw: false }), ...change } } }));
  }, []);

  // The scroll of each place (the outermost thing that scrolls in the reader's body), put back when the place is shown again
  const bodyRef = useRef<HTMLDivElement>(null);
  const scrolls = useRef(new Map<string, { el: Element; top: number }>());
  // Keyed by the trail too: another trail starts with every place at the top
  const scrollId = `${trailId ?? 0}|${open}`;
  const restoringScroll = useRef<string | null>(null);
  const scrollKey = useRef(scrollId);
  useLayoutEffect(() => { scrollKey.current = scrollId; }, [scrollId]);
  const onBodyScroll = useCallback((event: UIEvent) => {
    const el = event.target;
    if (!(el instanceof Element) || !bodyRef.current?.contains(el)) return;
    const readerScroll = bodyRef.current.querySelector(READER_SCROLL);
    if (readerScroll && el !== readerScroll) return;
    // Loading/layout can clamp the new scroller to zero. Keep the saved place until it can be restored.
    if (restoringScroll.current === scrollKey.current) return;
    const known = scrolls.current.get(scrollKey.current);
    if (known && known.el !== el && known.el.isConnected && known.el.contains(el)) return;
    scrolls.current.set(scrollKey.current, { el, top: el.scrollTop });
    // The position itself is kept in the ref above. State only says that this place has been scrolled, once, so scrolling a long page does not draw it again each time.
    const top = el.scrollTop;
    setPlaceUi((prev) => (prev.places[open]?.top !== undefined ? prev : { ...prev, places: { ...prev.places, [open]: { ...(prev.places[open] ?? { file: null, mode: null, raw: false }), top } } }));
  }, [open]);
  useEffect(() => {
    const saved = scrolls.current.get(scrollId);
    const body = bodyRef.current;
    if (!saved || typeof saved.top !== 'number' || saved.top < 0 || !body) return undefined;
    const want = saved.top;
    restoringScroll.current = scrollId;
    const find = (): HTMLElement | null => {
      const primary = body.querySelector<HTMLElement>(READER_SCROLL);
      if (primary) return primary.scrollHeight > primary.clientHeight + 1 ? primary : null;
      const walk = (node: Element): HTMLElement | null => {
        for (const child of Array.from(node.children)) {
          if (child instanceof HTMLElement && child.scrollHeight > child.clientHeight + 1 && /(auto|scroll)/.test(getComputedStyle(child).overflowY)) return child;
          const inner = walk(child);
          if (inner) return inner;
        }
        return null;
      };
      return walk(body);
    };
    let stopped = false;
    const resize = new ResizeObserver(() => restore());
    const changes = new MutationObserver(() => { watchSizes(); restore(); });
    const stop = () => {
      stopped = true;
      resize.disconnect();
      changes.disconnect();
      if (restoringScroll.current === scrollId) restoringScroll.current = null;
    };
    const restore = () => {
      if (stopped) return;
      const el = find();
      // A slow preview (or a temporarily hidden dock) may not have its full height yet.
      if (!el || el.clientHeight === 0) return;
      // Show the closest available place even if the file was shortened; keep the desired place for later growth.
      el.scrollTop = Math.min(want, el.scrollHeight - el.clientHeight);
      if (Math.abs(el.scrollTop - want) < 1) stop();
    };
    const watchSizes = () => {
      resize.observe(body);
      for (const child of body.querySelectorAll('*')) resize.observe(child);
    };
    watchSizes();
    changes.observe(body, { childList: true, subtree: true, attributes: true, characterData: true });
    body.addEventListener('wheel', stop, { passive: true });
    body.addEventListener(READER_SCROLL_INTENT, stop);
    body.addEventListener('pointerdown', stop);
    body.addEventListener('keydown', stop);
    // Assistive activation can send a click without pointer/key events first.
    body.addEventListener('click', stop);
    restore();
    return () => { stop(); body.removeEventListener('wheel', stop); body.removeEventListener(READER_SCROLL_INTENT, stop); body.removeEventListener('pointerdown', stop); body.removeEventListener('keydown', stop); body.removeEventListener('click', stop); };
  }, [scrollId, portalHost]);

  // An answer opens its file at the part a card is from: once the text is drawn, the heading of that part is scrolled to the top.
  // It waits a moment for the page to settle, and stops as soon as the person scrolls.
  const wantedHeading = target.heading;
  const loaded = Boolean(data);
  useEffect(() => {
    const body = bodyRef.current;
    // Returning to a place keeps its saved scroll, rather than repeating its initial heading jump.
    if (!wantedHeading || !loaded || !body || scrolls.current.has(scrollId)) return undefined;
    const want = wantedHeading.trim();
    let frame = 0;
    let tries = 0;
    let done = false;
    const stop = () => { done = true; cancelAnimationFrame(frame); };
    const step = () => {
      if (done) return;
      const heading = Array.from(body.querySelectorAll<HTMLElement>('h1, h2, h3, h4, h5, h6')).find((el) => el.textContent?.trim() === want);
      if (heading) {
        heading.scrollIntoView({ block: 'start' });
        if (tries >= 3) return;
      }
      if (tries++ < FOCUS_FRAMES) frame = requestAnimationFrame(step);
    };
    body.addEventListener('wheel', stop, { passive: true });
    body.addEventListener(READER_SCROLL_INTENT, stop);
    body.addEventListener('pointerdown', stop);
    body.addEventListener('keydown', stop);
    step();
    return () => { stop(); body.removeEventListener('wheel', stop); body.removeEventListener(READER_SCROLL_INTENT, stop); body.removeEventListener('pointerdown', stop); body.removeEventListener('keydown', stop); };
  }, [wantedHeading, loaded, open, request, scrollId]);

  const toggleMaximized = useCallback(() => {
    pendingFullscreenFocus.current = true;
    setMaximized((prev) => !prev);
  }, []);

  useLayoutEffect(() => {
    if (pendingFullscreenFocus.current) {
      pendingFullscreenFocus.current = false;
      fullscreenToggleRef.current?.focus({ preventScroll: true });
    }
  }, [maximized]);

  const handleClose = useCallback(() => {
    setMaximized(false);
    onClose();
  }, [onClose]);

  // Rendered or raw is for what is open: another file starts rendered.

  // The card's text is one quiet line; when it has more, "More" opens it (up to a quarter of the reader) and "Less" closes it.
  const noteRef = useRef<HTMLDivElement>(null);
  const [noteOpenFor, setNoteOpenFor] = useState<string | null>(null);
  const [noteLong, setNoteLong] = useState(false);
  const noteKey = `${open}\u0000${target.text ?? ''}`;
  // Open only for the card it was opened on: another card is drawn closed from its first frame.
  const noteOpen = noteOpenFor === noteKey;
  // Closed, the one-line box never keeps a scroll position from when it was open.
  useLayoutEffect(() => { if (!noteOpen && noteRef.current) noteRef.current.scrollTop = 0; }, [noteOpen, noteKey]);
  useLayoutEffect(() => {
    const node = noteRef.current;
    if (!node || noteOpen) return undefined;
    const measure = () => setNoteLong(node.scrollHeight > node.clientHeight + 1 || node.scrollWidth > node.clientWidth + 1);
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(node);
    return () => watch.disconnect();
  }, [noteKey, noteOpen, portalHost]);
  const raw = place?.raw ?? false;
  // A file can be downloaded and shown by the server; a source document is read through the storage port and has neither.
  const fileUrl = source ? '' : documentFileUrl(workspaceId, path, repo?.name);
  const repoName = repo?.name;
  const repoPath = repo?.path;
  const links = useMemo<MarkdownDocumentLinks>(() => ({ workspaceRoot: repoPath ?? workspacePath, documentPath: path, resolveReferences: true, fileUrl: (name) => documentFileUrl(workspaceId, name, repoName), onOpenFile: (name, line, opener) => onOpenFile(name, line, repoPath ?? workspacePath, opener) }), [workspaceId, workspacePath, path, repoName, repoPath, onOpenFile]);

  // The words of the card the file belongs to: their links open files in this reader, by their path from the workspace folder
  const noteLinks = useMemo<MarkdownDocumentLinks>(() => ({ workspaceRoot: workspacePath, resolveReferences: true, fileUrl: (name) => documentFileUrl(workspaceId, name), onOpenFile: (name, line, opener) => onOpenFile(name, line, workspacePath, opener) }), [workspaceId, workspacePath, onOpenFile]);

  // Escape pressed in the page of an HTML document, where the keyboard may be (a key in a frame never reaches this page): its script
  // says so with one fixed message. Only from a frame of this reader: its origin is "null", which says nothing, and a message from
  // anywhere else (the app's own page, another window) is not Escape.
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.data !== ESCAPE_MESSAGE || !event.source) return;
      if (isCodeWindowOpen()) return;
      const frames = panel.current?.querySelectorAll('iframe') ?? [];
      if (Array.from(frames).some((frame) => frame.contentWindow === event.source)) {
        if (maximized) setMaximized(false);
        else if (back) back.onBack();
        else onClose();
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [onClose, maximized, back]);

  // Escape when maximized: returns back to previous layout (large or side).
  // Escape that closes an open menu popup, find widget, or modal is theirs alone.
  useEffect(() => {
    if (!maximized || !active) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (isCodeWindowOpen()) return;
      if (document.querySelector('[data-slot="menu-popup"], .find-widget.visible, .monaco-menu-container, [role="dialog"]:not([data-board-reader-fullscreen])')) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      pendingFullscreenFocus.current = true;
      setMaximized(false);
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [maximized, active]);

  const navKeysRef = useRef({ back, onNext, onPrevious });
  useLayoutEffect(() => {
    navKeysRef.current = { back, onNext, onPrevious };
  }, [back, onNext, onPrevious]);

  // Keyboard navigation between elements: [ and ] or Alt+ArrowLeft and Alt+ArrowRight
  useEffect(() => {
    if (!active) return;
    const onKeyDown = (event: KeyboardEvent) => {
      // A covering window, dialog or menu owns these keys, including while its focus is settling.
      if (isCodeWindowOpen() || document.querySelector('[role="dialog"], [data-slot="menu-popup"]')) return;
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable ||
          target.closest('.monaco-editor, [role="dialog"]:not([data-board-reader-fullscreen])'))
      ) {
        return;
      }
      if (event.defaultPrevented) return;

      const { back: curBack, onNext: curNext, onPrevious: curPrevious } = navKeysRef.current;
      if (event.altKey && event.key === 'ArrowLeft') {
        event.preventDefault();
        if (curBack) {
          // One step back along the trail
          setMaximized(false);
          curBack.onBack();
        } else if (curPrevious) {
          // Previous card
          curPrevious();
        }
        // With no trail and no previous card, stay in the app: preventDefault is called and does nothing
      } else if (event.key === '[') {
        if (curPrevious) {
          event.preventDefault();
          curPrevious();
        }
      } else if (event.key === ']' || (event.altKey && event.key === 'ArrowRight')) {
        if (curNext) {
          event.preventDefault();
          curNext();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [active]);

  const restoreFocusRef = useRef(restoreFocus);
  useLayoutEffect(() => {
    restoreFocusRef.current = restoreFocus;
  }, [restoreFocus]);
  const restoreSucceededRef = useRef<number | null>(null);
  const restoreConsumedRef = useRef<number | null>(null);
  const prevTakeContextRef = useRef({ request, active, portalHost });
  const frame = useRef(0);
  const take = useCallback(() => {
    cancelAnimationFrame(frame.current);
    let tries = 0;
    const step = () => {
      // An input or menu chosen since opening owns the keyboard, even if our first effect/frame was delayed.
      const held = document.activeElement;
      if (tries > 0 && held && held !== title.current && (panel.current?.contains(held) || held.closest('[data-slot="menu-popup"]'))) return;
      const pendingBack = restoreFocusRef.current;
      const wantedBack = pendingBack?.request === request && restoreConsumedRef.current !== request ? pendingBack.target : null;
      const backTargetEl = wantedBack ? findOpenerTarget(wantedBack) : null;
      if (backTargetEl && (!panel.current || panel.current.contains(backTargetEl))) {
        backTargetEl.focus({ preventScroll: true });
        if (document.activeElement === backTargetEl) {
          restoreSucceededRef.current = request;
          return;
        }
      } else if (tries === 0 || !wantedBack) {
        title.current?.focus({ preventScroll: true });
      }
      if ((wantedBack || document.activeElement !== title.current) && tries++ < FOCUS_FRAMES) {
        frame.current = requestAnimationFrame(step);
      } else if (wantedBack) {
        restoreConsumedRef.current = request;
      }
    };
    step();
  }, [request]);
  useLayoutEffect(() => {
    const prev = prevTakeContextRef.current;
    if (prev.request === request && (prev.portalHost !== portalHost || (!prev.active && active)) && restoreSucceededRef.current === request) {
      restoreConsumedRef.current = request;
    }
    prevTakeContextRef.current = { request, active, portalHost };
    if (!active) return undefined;
    take();
    return () => cancelAnimationFrame(frame.current);
  }, [active, request, take, portalHost]);
  // Covering the canvas makes it inert, and the keyboard drops to the page if it was on a card: it goes to the reader. Only then:
  // the keyboard may be somewhere else (the chat, a field), and stays there.
  useEffect(() => {
    const held = document.activeElement;
    const lost = !held || held === document.body || (held.closest('[inert]') !== null && Boolean(slot?.parentElement?.contains(held)));
    if (active && covering && lost) {
      if (restoreSucceededRef.current === request) restoreConsumedRef.current = request;
      take();
    }
  }, [active, covering, request, take, slot]);

  const kind = data?.kind;
  const canViewSource = !isKnowledge && (isHtml || kind === 'markdown' || kind === 'html');
  // A source document's "path" is its stored name.
  const copyLabel = source ? 'Copy name' : 'Copy path';
  // Said for what was open when it was copied: another card starts without it.
  const [copiedFor, setCopiedFor] = useState<{ open: string; result: 'done' | 'failed' } | null>(null);
  const [pictureCopyFor, setPictureCopyFor] = useState<{ open: string; ok: boolean; message: string; repeat: boolean } | null>(null);
  const copiedKey = `${request}:${open}`;
  const copied = copiedFor?.open === copiedKey ? copiedFor.result : null;
  const pictureCopy = pictureCopyFor?.open === copiedKey ? pictureCopyFor : null;
  const noun = source ? 'name' : 'path';
  const copyTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const pictureCopyTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const pictureCopyGen = useRef(0);
  useEffect(() => () => {
    clearTimeout(copyTimer.current);
    clearTimeout(pictureCopyTimer.current);
    // A picture copy still being rendered when the Reader closes must not write or set a status
    pictureCopyGen.current += 1;
  }, []);
  // Another document is a new copy target: a copy of the one before must not write over it
  useEffect(() => { pictureCopyGen.current += 1; }, [copiedKey, fileUrl]);
  const copyPath = () => {
    const finish = (ok: boolean) => {
      setPictureCopyFor(null);
      setCopiedFor({ open: copiedKey, result: ok ? 'done' : 'failed' });
      clearTimeout(copyTimer.current);
      copyTimer.current = setTimeout(() => setCopiedFor(null), 1500);
    };
    safeCopyToClipboard(path).then(finish, () => finish(false));
  };
  const copyPicture = () => {
    if (!fileUrl) return;
    const gen = ++pictureCopyGen.current;
    const targetKey = copiedKey;
    const repeat = pictureCopyFor?.open === targetKey ? !pictureCopyFor.repeat : false;
    void copyPictureToClipboard({ src: fileUrl, fallbackPath: path, isCurrent: () => gen === pictureCopyGen.current }).then((result) => {
      if (gen !== pictureCopyGen.current) return;
      setCopiedFor(null);
      setPictureCopyFor({ open: targetKey, ok: result.ok, message: result.message, repeat });
      clearTimeout(pictureCopyTimer.current);
      pictureCopyTimer.current = setTimeout(() => setPictureCopyFor(null), 2500);
    });
  };
  const quiet = 'inline-flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:bg-accent focus-visible:text-foreground focus-visible:ring-2 focus-visible:ring-ring data-[popup-open]:bg-accent data-[popup-open]:text-foreground';

  // The pointer is still over the card's position after opening. If it lands on the scrim
  // or header, take an ordinary vertical wheel as reading intent. The body and its nested
  // scrollers keep native browser handling.
  useEffect(() => {
    const host = panel.current;
    if (!active || !large || maximized || !documentWindow || !host) return;
    const wheel = (event: WheelEvent) => {
      const body = bodyRef.current;
      if (!body || !(event.target instanceof Node) || body.contains(event.target) ||
          event.defaultPrevented || !event.cancelable || event.ctrlKey || event.metaKey ||
          event.shiftKey || Math.abs(event.deltaX) >= Math.abs(event.deltaY) || isCodeWindowOpen() ||
          document.querySelector('[role="dialog"], [role="alertdialog"], [data-slot="menu-popup"], [data-slot="popover-popup"]')) return;
      const note = noteRef.current;
      if (note?.contains(event.target) && note.scrollHeight > note.clientHeight && noteOpen) return;
      const scroll = body.querySelector<HTMLElement>(READER_SCROLL);
      if (!scroll || scroll.scrollHeight <= scroll.clientHeight) return;
      event.preventDefault();
      body.dispatchEvent(new Event(READER_SCROLL_INTENT));
      const scale = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? scroll.clientHeight : 1;
      scroll.scrollTop += event.deltaY * scale;
    };
    host.addEventListener('wheel', wheel, { passive: false });
    return () => host.removeEventListener('wheel', wheel);
  }, [active, large, maximized, documentWindow, noteOpen, portalHost]);

  const boardAuthorLabel = artifactAuthorLabel(data?.author);
  const boardEditedLabel = data?.modifiedAt
    ? artifactEditedLabel({
      modifiedAt: data.modifiedAt,
      updatedBy: data.updatedBy,
      author: data.author,
      includeDate: true,
      capitalize: !boardAuthorLabel,
    })
    : '';
  const boardFullDate = artifactFullCalendarDate(data?.modifiedAt);
  const displayPath = repo ? `${repo.name} · ${path}` : path;
  const metaTooltip = [boardAuthorLabel, boardFullDate ? `edited ${boardFullDate}` : boardEditedLabel, displayPath].filter(Boolean).join(' · ');

  const sectionNode = (
    <section
      aria-label="Reader"
      data-board-reader=""
      data-reader-doc={open}
      className={cn(
        '@container flex min-h-0 flex-col bg-background',
        maximized
          ? 'h-full w-full'
          : large
            ? 'z-20 overflow-hidden rounded-xl border border-border shadow-2xl'
            : covers
              ? 'absolute inset-0 z-20 border-border'
              : 'relative z-20 shrink-0 border-l border-border shadow-lg',
      )}
      style={
        maximized
          ? undefined
          : large
            ? { width: `${largeWindow.width * 100}%`, height: `${largeWindow.height * 100}%` }
            : covers
              ? undefined
              : { width }
      }
    >
      <header
        // With a trail the Back button has a row of its own where the window is narrow (the title would have no room), and the start of the line where it is wide
        className="flex h-auto min-h-12 shrink-0 flex-wrap items-center gap-2 border-b border-border py-1 pl-3 pr-2 select-none @[44rem]:h-12 @[44rem]:flex-nowrap @[44rem]:py-0"
        onDoubleClick={(e) => {
          if ((e.target as HTMLElement).closest('button, a, [role="button"], [role="menu"], input')) return;
          toggleMaximized();
        }}
      >
        {back && (
          <div className="order-0 flex basis-full @[44rem]:max-w-[30%] @[44rem]:basis-auto">
          <button
            type="button"
            className="nodrag nopan inline-flex h-6 max-w-full shrink-0 items-center gap-0.5 rounded-md border border-border/60 bg-muted/30 pl-1 pr-2 text-xs font-medium text-foreground outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
            aria-label={`Back to ${back.label}`}
            title={`Back to ${back.label} (Esc or Alt+←)`}
            onClick={() => { setMaximized(false); back.onBack(); }}
          >
            <ChevronLeft aria-hidden="true" className="size-3.5 shrink-0" />
            <span className="truncate">{back.label}</span>
          </button>
          </div>
        )}
        <div className="order-1 min-w-0 flex-[1_1_8rem]">
          <h2
            ref={title}
            tabIndex={-1}
            className="truncate text-sm font-semibold leading-5 text-foreground cursor-default focus:outline-none focus-visible:underline focus-visible:underline-offset-4"
            title={shownTitle}
          >
            {shownTitle}
          </h2>
          <p className="truncate text-xs leading-4 text-muted-foreground" title={metaTooltip} data-reader-meta="">
            {boardAuthorLabel && <span className="font-medium text-foreground" data-artifact-author="">{boardAuthorLabel}</span>}
            {boardEditedLabel && <>
              {boardAuthorLabel && ' · '}
              {data?.modifiedAt
                ? <time dateTime={data.modifiedAt} title={boardFullDate || undefined}>{boardEditedLabel}</time>
                : boardEditedLabel}
            </>}
            {(boardAuthorLabel || boardEditedLabel) && ' · '}
            <span className="font-mono">{displayPath}</span>
          </p>
        </div>
        <div className="order-3 flex flex-wrap items-center gap-1">
          {kind === 'image' && fileUrl && (
            <button
              type="button"
              onClick={copyPicture}
              className="nodrag nopan inline-flex h-7 min-h-6 shrink-0 items-center gap-1 whitespace-nowrap rounded-md border border-border/60 bg-muted/30 px-2 text-xs font-medium text-foreground hover:bg-muted/70 transition-colors cursor-pointer"
            >
              <Copy className="size-3.5" aria-hidden="true" />
              <span>Copy picture</span>
            </button>
          )}
          {!readOnly && isVideo && (
            <button
              type="button"
              onClick={() => toggleArtifactPin(workspaceId, {
                path,
                repo: repo?.name,
                label: path.split('/').pop() || path,
                fileKind: 'video',
              })}
              aria-pressed={pins.some((pin) => pin.kind === 'artifact' && pin.path === path && (pin.repo || undefined) === (repo?.name || undefined))}
              aria-label={pins.some((pin) => pin.kind === 'artifact' && pin.path === path && (pin.repo || undefined) === (repo?.name || undefined)) ? 'Unpin from workspace header' : 'Pin to workspace header'}
              title={pins.some((pin) => pin.kind === 'artifact' && pin.path === path && (pin.repo || undefined) === (repo?.name || undefined)) ? 'Unpin from workspace header' : 'Pin to workspace header'}
              className={cn(quiet, pins.some((pin) => pin.kind === 'artifact' && pin.path === path && (pin.repo || undefined) === (repo?.name || undefined)) && 'text-primary')}
            >
              <Pin className="size-4" aria-hidden="true" />
            </button>
          )}
          {onAskInCLI && (
            <button
              type="button"
              onClick={() => {
                onAskInCLI(askCard(fileAskCard(target, target.card)));
              }}
              className="nodrag nopan inline-flex h-7 items-center gap-1 rounded-md border border-border/60 bg-muted/30 px-2 text-xs font-medium text-muted-foreground hover:bg-muted/70 hover:text-foreground transition-colors cursor-pointer"
              title="Ask about this document in CLI"
            >
              <Terminal className="size-3.5" aria-hidden="true" />
              <span>Ask in CLI</span>
              <span aria-hidden="true">↗</span>
            </button>
          )}
          <Menu>
            <MenuTrigger className={quiet} aria-label="More actions" title="More actions">{copied === 'done' ? <Check aria-hidden="true" className="size-4" /> : copied === 'failed' ? <CircleAlert aria-hidden="true" className="size-4 opacity-70" /> : <MoreHorizontal aria-hidden="true" className="size-4" />}</MenuTrigger>
            <MenuPopup align="end" className="w-56" positionerClassName={maximized ? 'z-[110]' : undefined}>
              {/* Beside the canvas only where there is room for both: where the dock would cover it, it is no better than the window. */}
              {large
                ? !covers && (
                    <MenuItem
                      onClick={() => {
                        if (maximized) {
                          pendingFullscreenFocus.current = true;
                          setMaximized(false);
                        }
                        onLayout('side');
                      }}
                    >
                      <PanelRight aria-hidden="true" />Show beside the board
                    </MenuItem>
                  )
                : (
                    <MenuItem
                      onClick={() => {
                        if (maximized) {
                          pendingFullscreenFocus.current = true;
                          setMaximized(false);
                        }
                        onLayout('large');
                      }}
                    >
                      <Maximize2 aria-hidden="true" />Show large
                    </MenuItem>
                  )}
              <>
                  {!source && !isKnowledge && isHtml && (
                    <MenuItem render={<a href={activeViewUrl ?? `${fileUrl}&open=1`} target="_blank" rel="noopener noreferrer" />}>
                      <SquareArrowOutUpRight aria-hidden="true" />Open in browser
                    </MenuItem>
                  )}
                  {!source && !isKnowledge && !isHtml && kind === 'html' && (
                    <MenuItem render={<a href={`${fileUrl}&open=1`} target="_blank" rel="noopener noreferrer" />}>
                      <SquareArrowOutUpRight aria-hidden="true" />Open in new window
                    </MenuItem>
                  )}
                  {!source && !isKnowledge && (isHtml || kind === 'html') && <MenuSeparator />}
                  {canViewSource && (
                    <MenuItem onClick={() => changePlace(open, { raw: !raw })}>
                      {raw ? <Eye aria-hidden="true" /> : <Code2 aria-hidden="true" />}
                      {raw ? 'View page' : 'View source'}
                    </MenuItem>
                  )}
                  <MenuItem onClick={copyPath}><Copy aria-hidden="true" />{copyLabel}</MenuItem>
                  {!source && !isKnowledge && (
                    <MenuItem
                      render={
                        <a
                          href={(isHtml || isVideo) && activeViewUrl ? `${activeViewUrl}?download=1` : `${fileUrl}&download=1`}
                          download={path.split('/').pop()}
                        />
                      }
                    >
                      <Download aria-hidden="true" />Download
                    </MenuItem>
                  )}
              </>
            </MenuPopup>
          </Menu>
          <span
            role="status"
            aria-live="polite"
            className={
              pictureCopy
                ? cn('px-1 text-xs font-medium whitespace-nowrap', pictureCopy.ok ? 'text-primary' : 'text-destructive')
                : 'sr-only'
            }
          >
            {pictureCopy
              ? `${pictureCopy.message}${pictureCopy.repeat ? '\u00A0' : ''}`
              : copied === 'done'
                ? `${noun === 'name' ? 'Name' : 'Path'} copied`
                : copied === 'failed'
                  ? `Could not copy the ${noun}`
                  : ''}
          </span>
          <button
            ref={fullscreenToggleRef}
            type="button"
            className={quiet}
            aria-label={maximized ? 'Exit full screen' : 'Full screen'}
            title={maximized ? 'Exit full screen (Esc)' : 'Full screen'}
            aria-pressed={maximized}
            onClick={toggleMaximized}
          >
            {maximized ? (
              <Minimize2 aria-hidden="true" className="size-4" />
            ) : (
              <Maximize2 aria-hidden="true" className="size-4" />
            )}
          </button>
          <button
            type="button"
            className={quiet}
            aria-label="Close"
            title="Close"
            onClick={handleClose}
          >
            <X aria-hidden="true" className="size-4" />
          </button>
        </div>
        {indexInfo && indexInfo.total > 1 && (
          <div className="order-2 flex items-center gap-0.5 rounded-md border border-border/60 bg-muted/30 p-0.5" role="group" aria-label="Item navigation">
            <button
              type="button"
              className={cn(quiet, 'size-6 disabled:opacity-30 disabled:pointer-events-none')}
              aria-label={previousTitle ? `Previous: ${previousTitle} ([ or Alt+←])` : 'Previous item ([ or Alt+←])'}
              title={previousTitle ? `Previous: ${previousTitle} ([ or Alt+←])` : 'Previous item ([ or Alt+←])'}
              disabled={!onPrevious}
              onClick={onPrevious}
            >
              <ChevronLeft aria-hidden="true" className="size-3.5" />
            </button>
            <span
              className="px-1.5 font-mono text-[11px] font-medium tabular-nums text-muted-foreground select-none"
              aria-label={`Item ${indexInfo.current} of ${indexInfo.total}`}
            >
              {indexInfo.current} / {indexInfo.total}
            </span>
            <button
              type="button"
              className={cn(quiet, 'size-6 disabled:opacity-30 disabled:pointer-events-none')}
              aria-label={nextTitle ? `Next: ${nextTitle} (] or Alt+→)` : 'Next item (] or Alt+→)'}
              title={nextTitle ? `Next: ${nextTitle} (] or Alt+→)` : 'Next item (] or Alt+→)'}
              disabled={!onNext}
              onClick={onNext}
            >
              <ChevronRight aria-hidden="true" className="size-3.5" />
            </button>
          </div>
        )}
      </header>
      <div ref={bodyRef} onScrollCapture={onBodyScroll} className="min-h-0 flex-1 overflow-hidden">
        <DiagramFullScreenContext value={maximized ? 'fullscreen' : 'available'}>
          {isKnowledge ? (
            <BoardKnowledge key={open} workspaceId={workspaceId} entry={target.knowledge?.entry} request={request} />
          ) : isHtml ? (
            <ReaderPage
              key={open}
              workspaceId={workspaceId}
              path={path}
              repo={repo?.name}
              raw={raw}
              onViewUrlReady={handleViewUrlReady}
              onAskInCLI={!readOnly && onAskInCLI ? (text) => onAskInCLI({ line: text, preserveFocus: false }) : undefined}
              onOpenInBrowser={!readOnly ? (url, label) => {
                openInAppBrowser(workspaceId, { url, title: label });
                navigate(workspaceMenuPath(workspaceId, 'browser'));
              } : undefined}
              pinned={pins.some((pin) => pin.kind === 'artifact' && pin.path === path && (pin.repo || undefined) === (repo?.name || undefined))}
              onTogglePin={!readOnly ? () => toggleArtifactPin(workspaceId, {
                path,
                repo: repo?.name,
                label: path.split('/').pop() || path,
                fileKind: 'html',
              }) : undefined}
            />
          ) : isVideo ? (
            <VideoReviewer
              key={open}
              workspaceId={workspaceId}
              path={path}
              repo={repo?.name}
              onViewUrlReady={handleViewUrlReady}
              onAskInCLI={!readOnly && onAskInCLI ? (text) => onAskInCLI({ line: text, preserveFocus: false }) : undefined}
            />
          ) : (
            <DiagramFixContext value={fixDiagram}>
              <DocumentViewer
                key={open}
                fill
                fillFrame
                chromeless
                title={path}
                lineTools={!isKnowledge ? { notes, request, active, readOnly, onDone: finishNote, onAsk: !readOnly && onAskInCLI ? askLines : undefined, openNoteId: target.lineNoteId } : undefined}
                preview={data}
                raw={raw}
                fileUrl={fileUrl}
                links={links}
                imageExpanded={maximized}
                onImageClick={toggleMaximized}
                status={<>
                  {preview.isPending && <p role="status" className="text-sm text-muted-foreground">Opening document…</p>}
                  {preview.isError && <p role="alert" className="text-sm text-destructive">
                    {preview.error instanceof Error ? preview.error.message : 'Unable to open document.'}{' '}
                    <Button size="sm" variant="outline" onClick={() => void preview.refetch()}>Retry preview</Button>
                  </p>}
                </>}
              />
            </DiagramFixContext>
          )}
        </DiagramFullScreenContext>
      </div>
      {(target.text || target.byline) && <footer aria-label="About this card" className="flex max-h-[25%] shrink-0 flex-wrap items-start gap-x-3 border-t border-border px-3 py-1.5 text-xs leading-5 text-muted-foreground">
        {target.text && <div
          id="board-reader-note"
          ref={noteRef}
          data-closed={noteOpen ? undefined : ''}
          className={cn('board-text min-w-0 flex-[1_1_100%] break-words @[32.5rem]:flex-[1_1_0%]', noteOpen ? 'max-h-[calc(100%-1.25rem)] self-stretch overflow-auto @[32.5rem]:max-h-full' : 'line-clamp-1 max-h-5 overflow-hidden')}
        ><ChatMarkdown content={target.text} links={noteLinks} onCard cut={!noteOpen && noteLong} /></div>}
        {target.text && (noteLong || noteOpen) && <button
          type="button"
          aria-expanded={noteOpen}
          aria-controls="board-reader-note"
          className="shrink-0 rounded-sm text-xs font-medium text-muted-foreground underline-offset-2 hover:text-foreground hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring"
          onClick={() => setNoteOpenFor(noteOpen ? null : noteKey)}
        >{noteOpen ? 'Less' : 'More'}</button>}
        {target.byline && <p className="ml-auto min-w-0 max-w-[40%] truncate text-[11px]" title={target.byline}>{target.byline}</p>}
      </footer>}
    </section>
  );

  // Static rendering has no layout host; keep the reader content available to server consumers.
  if (typeof document === 'undefined') return sectionNode;

  // The portal never changes its container: resizing a live HTML page must not recreate its browsing context.
  // Its empty slot reserves the ordinary dock and measures the Board pane, outside the scaled canvas planes.
  return <>
    <div
      ref={setSlot}
      aria-hidden="true"
      className={large || covers ? 'pointer-events-none absolute inset-0' : 'pointer-events-none relative shrink-0'}
      style={!large && !covers ? { width } : undefined}
    />
    {portalHost && createPortal(
      <div
        ref={panel}
        data-board-reader-fullscreen={maximized ? '' : undefined}
        role={maximized ? 'region' : undefined}
        aria-label={maximized ? 'Fullscreen Reader' : undefined}
        inert={!active ? true : undefined}
        className={maximized ? 'fixed inset-0 z-[100] flex flex-col bg-background' : cn('fixed z-20 flex', large && 'items-center justify-center bg-background/50')}
        style={{
          display: active && (maximized || rect && rect.width > 0 && rect.height > 0) ? 'flex' : 'none',
          zIndex: maximized && codeOpen ? 20 : undefined,
          ...(!maximized && rect ? { left: rect.left, top: rect.top, width: rect.width, height: rect.height } : {}),
        }}
      >
        {sectionNode}
      </div>,
      portalHost,
    )}
  </>;
}
