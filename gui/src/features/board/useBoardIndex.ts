/**
 * The Board's index, at its side: whether it is open (docked, or as a drawer on a narrow Board), what it lists, its search, and where the
 * keyboard goes when it opens and closes.
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { isTypingTarget } from '../../lib/keys/typingTarget.js';
import { isCodeWindowOpen } from '../workspace-shell/codeWindowOpen.js';
import type { BoardArea } from './areas/types.js';
import {
  buildBoardNav, navStartsOpen, readNavChoice, readNavMode, SIDEBAR, sidebarDock, totalBoardWaiting, writeNavMode, writeNavOpen, type NavMode,
} from './boardNav.js';
import type { OpenReader } from './boardState.js';
import { useLayoutElementSize } from './useLayoutElementSize.js';

interface BoardIndexOptions {
  active: boolean;
  root: RefObject<HTMLDivElement | null>;
  areas: BoardArea[];
  areasLoading: boolean;
  stageSize: { width: number; height: number };
  reader: OpenReader | null;
  codeOpen: boolean;
  /** Closed, the index leaves a strip with its button at the side. The roads have that button in their corner. */
  rail: boolean;
  /** Lays the overview's view out again, for the room the index takes or leaves. */
  refitOverview: () => void;
}

export function useBoardIndex({ active, root, areas, areasLoading, stageSize, reader, codeOpen, rail, refitOverview }: BoardIndexOptions) {
  const [boardRow, setBoardRow] = useState<HTMLDivElement | null>(null);
  const boardRowSize = useLayoutElementSize(boardRow);
  const navDock = sidebarDock(boardRowSize.width);
  // What the person chose (kept per device), else what suits the Areas: it starts closed when that gives a better form of the overview
  // (cards over small cards over rows). That is decided once, when the Areas and the section's size are known and the index docks (where it overlays, it takes no
  // room, so there is nothing to decide), and then left alone as the board changes. Until it is decided, and until the stage has the
  // size it has with the index as decided, the board is laid out but not drawn: the index and the rows are not seen for a moment and
  // then replaced by cards.
  const [navChoice, setNavChoice] = useState(readNavChoice);
  const [navAuto, setNavAuto] = useState<boolean | null>(null);
  const [navShown, setNavShown] = useState(false);
  const navOpen = navChoice ?? navAuto ?? false;
  const navUndecided = navChoice === null && navAuto === null && !navDock.overlays;
  useLayoutEffect(() => {
    if (!navUndecided || areasLoading || areas.length === 0 || boardRowSize.width === 0) return;
    setNavAuto(navStartsOpen(areas, boardRowSize));
  }, [navUndecided, areasLoading, areas, boardRowSize]);
  const stageWidth = boardRowSize.width - (navOpen ? SIDEBAR.width : rail ? SIDEBAR.railWidth : 0);

  const navSettling = navChoice === null && !navShown && !navDock.overlays;
  useLayoutEffect(() => {
    if (navSettling && !navUndecided && Math.abs(stageSize.width - stageWidth) <= 1 && stageSize.height > 0) setNavShown(true);
  }, [navSettling, navUndecided, stageSize, stageWidth]);
  useEffect(() => {
    // The stage is sized by the layout: this only keeps the board from staying hidden if it ever is not
    if (!navSettling || navUndecided) return;
    const timer = setTimeout(() => setNavShown(true), 400);
    return () => clearTimeout(timer);
  }, [navSettling, navUndecided]);
  const [narrowNavOpen, setNarrowNavOpen] = useState(false);
  const navToggleRef = useRef<HTMLButtonElement>(null);
  const navFocusDue = useRef(false);
  const navExpanded = navDock.overlays ? narrowNavOpen : navOpen;
  const onToggleNavOpen = useCallback(() => {
    navFocusDue.current = true;
    refitOverview();
    writeNavOpen(!navOpen);
    setNavChoice(!navOpen);
  }, [navOpen, refitOverview]);
  const openNarrowNav = useCallback(() => {
    navFocusDue.current = true;
    setNarrowNavOpen(true);
  }, [setNarrowNavOpen]);
  const closeNarrowNav = useCallback(() => {
    navFocusDue.current = true;
    setNarrowNavOpen(false);
  }, [setNarrowNavOpen]);
  const [navMode, setNavModeState] = useState<NavMode>(readNavMode);
  const onNavModeChange = useCallback((next: NavMode) => {
    setNavModeState(next);
    writeNavMode(next);
  }, []);
  const [navQuery, setNavQuery] = useState('');
  const fileReturnPendingRef = useRef<{ kind: 'reader' | 'code'; seen: boolean } | null>(null);
  const [fileReturn, setFileReturn] = useState(0);
  useEffect(() => {
    const pending = fileReturnPendingRef.current;
    if (!pending) return;
    const busy = pending.kind === 'reader' ? Boolean(reader) : codeOpen;
    if (busy) { pending.seen = true; return; }
    if (!pending.seen) return;
    fileReturnPendingRef.current = null;
    if (!active) return;
    if (navDock.overlays) setNarrowNavOpen(true);
    setFileReturn((value) => value + 1);
  }, [reader, codeOpen, active, navDock.overlays]);
  const navSections = useMemo(
    () => buildBoardNav(areas, { mode: navMode, query: navQuery }),
    [areas, navMode, navQuery],
  );
  const navWaitingCount = useMemo(() => totalBoardWaiting(areas), [areas]);

  useEffect(() => {
    if (!navDock.overlays && narrowNavOpen) {
      setNarrowNavOpen(false);
    }
  }, [navDock.overlays, narrowNavOpen]);

  // The rail and the header each have their own toggle, so the one that was pressed is gone when the index opens or
  // closes: focus the one that is shown now (the narrow drawer's search box takes the focus when it opens)
  useLayoutEffect(() => {
    if (!navFocusDue.current) return;
    navFocusDue.current = false;
    if (navDock.overlays && narrowNavOpen) return;
    navToggleRef.current?.focus({ preventScroll: true });
  }, [navExpanded, navDock.overlays, narrowNavOpen]);

  /** Something is opened from the index: the drawer makes room, and the keyboard returns to the index when it closes. */
  const leaveIndexFor = useCallback((kind: 'reader' | 'code') => {
    fileReturnPendingRef.current = { kind, seen: false };
    if (navDock.overlays) setNarrowNavOpen(false);
  }, [navDock.overlays]);

  // The search is the Board index's own: opening it (it may be folded to its rail, or a drawer) and putting the keyboard in its box
  const [searchRequest, setSearchRequest] = useState(0);
  const openSearch = useCallback(() => {
    if (navDock.overlays) {
      if (!narrowNavOpen) openNarrowNav();
    } else if (!navOpen) {
      refitOverview();
      writeNavOpen(true);
      setNavChoice(true);
    }
    setSearchRequest((n) => n + 1);
  }, [navDock.overlays, narrowNavOpen, navOpen, openNarrowNav, refitOverview]);
  useEffect(() => {
    if (!active || areas.length === 0) return undefined;
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== '/' || event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
      // Another pane that owns the key while the keyboard is in it (the chat's saved conversations) keeps it; a modal dialog keeps it from the Board behind it
      if (isTypingTarget(event.target) || isCodeWindowOpen() || document.querySelector('[role="dialog"]') || document.activeElement?.closest('[data-slash-owner]')) return;
      event.preventDefault();
      openSearch();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [active, areas.length, openSearch]);

  // Narrow sidebar Escape handling
  useEffect(() => {
    if (!navDock.overlays || !narrowNavOpen || !active) return;
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (isCodeWindowOpen()) return;
      if (document.querySelector('[role="dialog"]')) return;
      const target = event.target;
      const inside = target instanceof Node && Boolean(root.current?.contains(target));
      if (!inside && target !== document.body && target !== document.documentElement) return;
      event.preventDefault();
      closeNarrowNav();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [navDock.overlays, narrowNavOpen, active, closeNarrowNav, root]);

  return {
    /** The row that holds the index and the stage. */
    setBoardRow,
    stageWidth, navSettling,
    /** The index lies over the Board, as a drawer that is open. */
    drawerOpen: navDock.overlays && narrowNavOpen, setNarrowNavOpen,
    navToggleRef, navExpanded, openSearch, leaveIndexFor,
    sidebar: {
      rail, dock: navDock, open: navOpen, onToggleOpen: onToggleNavOpen,
      narrowOpen: narrowNavOpen, onOpenNarrow: openNarrowNav, onCloseNarrow: closeNarrowNav,
      mode: navMode, onModeChange: onNavModeChange, query: navQuery, onQueryChange: setNavQuery,
      sections: navSections, waitingCount: navWaitingCount, focusSearch: searchRequest, fileReturn,
    },
  };
}
