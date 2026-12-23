import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { isAiArtifact } from './artifactFiles.js';
import type { ReaderDocumentDraftState } from './documentMutations.js';
import { focusGridCard, isElementVisible } from './elementFocus.js';
import type { ArtifactFilter } from './useArtifactFilter.js';
import type { useOpenReader } from './useOpenReader.js';

/** The files beside the open document. The button that hides them and the one that shows them take focus from each other. */
export function useReaderRail({ active, overlayRef, listRef }: {
  active: boolean;
  overlayRef: RefObject<HTMLElement | null>;
  listRef: RefObject<HTMLElement | null>;
}) {
  const [showNavRail, setShowNavRail] = useState(true);
  const navToggleFocusRef = useRef(false);

  const toggleNavRail = useCallback((show: boolean) => {
    navToggleFocusRef.current = true;
    setShowNavRail(show);
  }, []);

  useLayoutEffect(() => {
    if (!active || !navToggleFocusRef.current) return;
    navToggleFocusRef.current = false;
    const label = showNavRail ? 'Hide artifact navigation' : 'Show artifact navigation';
    const target = (overlayRef.current ?? listRef.current?.parentElement)?.querySelector(`button[aria-label="${label}"]`) ?? null;
    if (isElementVisible(target)) target.focus({ preventScroll: true });
  }, [active, showNavRail, overlayRef, listRef]);

  return { showNavRail, toggleNavRail };
}

/** Moves focus into the reader when it opens, and back to the card it was opened from when it closes. */
export function useReaderFocus({ active, draftsReady, readerDrafts, reader, filter, overlayRef, listRef, searchRef }: {
  active: boolean;
  draftsReady: boolean;
  readerDrafts: Record<string, ReaderDocumentDraftState>;
  reader: ReturnType<typeof useOpenReader>;
  filter: Pick<ArtifactFilter, 'folder' | 'folderNavSeq' | 'isSearching' | 'setShowAi'>;
  overlayRef: RefObject<HTMLElement | null>;
  listRef: RefObject<HTMLElement | null>;
  searchRef: RefObject<HTMLInputElement | null>;
}) {
  const { openPath, readerRepo, readerRequest, readerInitialEditing, readerOpenerRef, openerIdentityRef, lastOpenPathRef } = reader;
  const { folder, folderNavSeq, isSearching, setShowAi } = filter;
  const wasReaderOpenRef = useRef(false);
  const closedReaderForSearchRef = useRef(false);
  const prevReaderFocusRef = useRef({
    active,
    openPath,
    readerRequest,
    folderNavSeq,
    draftsReady,
  });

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
  }, [openPath, readerRepo, readerRequest, folderNavSeq, active, readerInitialEditing, readerDrafts, draftsReady, folder, isSearching,
    setShowAi, readerOpenerRef, openerIdentityRef, lastOpenPathRef, overlayRef, listRef, searchRef]);

  /** Typing in Search closed the reader: focus stays in the search field. */
  const keepFocusInSearch = useCallback(() => { closedReaderForSearchRef.current = true; }, []);
  return { keepFocusInSearch };
}
