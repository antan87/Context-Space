import { useEffect, type RefObject } from 'react';
import { isTypingTarget } from '../../lib/keys/typingTarget.js';
import type { DocumentViewerNavigation } from '../work-guidance/DocumentViewer.js';
import { ESCAPE_MESSAGE } from '../../lib/content/previewPolicy.js';
import { isCodeWindowOpen } from '../workspace-shell/codeWindowOpen.js';
import { hasVisibleOverlay } from './elementFocus.js';

/** "/" goes to Search, and Escape steps back: out of an edit, the open document or the search. */
export function useDocumentsShortcuts({ active, openPath, isSearching, clearSearch, closeReader, navigationRef, overlayRef, listRef, searchRef }: {
  active: boolean;
  openPath: string | null;
  isSearching: boolean;
  clearSearch: () => void;
  closeReader: () => void;
  navigationRef: RefObject<DocumentViewerNavigation | null>;
  overlayRef: RefObject<HTMLElement | null>;
  listRef: RefObject<HTMLElement | null>;
  searchRef: RefObject<HTMLInputElement | null>;
}) {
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
  }, [active, openPath, closeReader, isSearching, clearSearch, navigationRef, overlayRef, listRef, searchRef]);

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
  }, [active, openPath, closeReader, navigationRef, overlayRef]);
}
