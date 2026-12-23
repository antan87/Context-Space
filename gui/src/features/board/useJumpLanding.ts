/**
 * The end of a jump: once the card is drawn it is lit, and gets the keyboard or opens in the reader.
 */

import { useEffect, type Dispatch, type RefObject, type SetStateAction } from 'react';
import { firstControl, type ReaderTarget } from './boardActions.js';
import type { BoardArea } from './areas/types.js';
import type { SteppedState } from './boardState.js';
import { BOARD_NODE, nodeById } from './canvasView.js';
import type { useAreaContent } from './useAreaContent.js';
import type { useBoardMoves } from './useBoardMoves.js';
import type { useCardHighlight } from './useCardHighlight.js';
import type { useOpenRow } from './useOpenRow.js';

/** How many frames a jump waits for the card to be drawn in its Area, before it gives up. */
const JUMP_FRAMES = 30;

interface JumpLandingOptions extends
  Pick<ReturnType<typeof useBoardMoves>, 'pendingJump' | 'jumpTick' | 'setJumpTick' | 'jumpFramesRef' | 'clearJump'>,
  Pick<ReturnType<typeof useAreaContent>, 'areaReady' | 'areaNodes' | 'story' | 'storyShown' | 'answerDoc' | 'placeOf'>,
  Pick<ReturnType<typeof useOpenRow>, 'openRef' | 'setOpenState' | 'chooseTab'> {
  stepped: SteppedState;
  activeArea: BoardArea | undefined;
  /** The canvas can be moved: it has been drawn once. A story and an answer have none. */
  areaInstance: object | null;
  areaCanvasContainer: HTMLElement | null;
  areaCanvasSize: { width: number; height: number };
  backButtonRef: RefObject<HTMLButtonElement | null>;
  /** Set while the Board moves the keyboard itself, so that the view does not follow it. */
  focusingRef: RefObject<boolean>;
  setHighlightedNode: ReturnType<typeof useCardHighlight>;
  setThreadSelectedId: Dispatch<SetStateAction<string | null>>;
  openInReader: (target: ReaderTarget, from: HTMLElement | null) => void;
}

export function useJumpLanding({
  pendingJump, jumpTick, setJumpTick, jumpFramesRef, clearJump, stepped, activeArea, areaReady, areaInstance, areaNodes, story, storyShown, answerDoc, placeOf,
  openRef, setOpenState, chooseTab, areaCanvasContainer, areaCanvasSize, backButtonRef, focusingRef, setHighlightedNode, setThreadSelectedId, openInReader,
}: JumpLandingOptions) {
  // A card in a folded row, behind "+N more" or on another page is drawn when its row is open at its page
  useEffect(() => {
    if (
      !pendingJump ||
      stepped?.phase !== 'open' ||
      activeArea?.id !== pendingJump.areaId ||
      !areaReady ||
      (!areaInstance && !story && !answerDoc)
    ) {
      return;
    }

    const matchesTarget = (id: string | undefined, targetId: string) => {
      if (!id) return false;
      if (id === targetId) return true;
      if (id.includes(':step:') && targetId.includes(':step:')) {
        return id.split(':step:')[1] === targetId.split(':step:')[1];
      }
      return false;
    };

    // A question seen in a peek still needs to be kept before its index jump lands.
    const keepQuestion = story && pendingJump.nodeId.startsWith('decision:') && pendingJump.nodeId !== openRef.current.rowId;
    const nodeEl = keepQuestion ? undefined : areaCanvasContainer?.querySelector<HTMLElement>(nodeById(pendingJump.nodeId)) ?? Array.from(
      areaCanvasContainer?.querySelectorAll<HTMLElement>(BOARD_NODE) ?? [],
    ).find((el) => matchesTarget(el.dataset.id, pendingJump.nodeId));

    if (!nodeEl) {
      // The cards of an Area that was just chosen are drawn a frame or two later (and the old Area's are on the screen until then):
      // look again each frame for a while, and give up at once on a card that this Area does not have
      // A story draws what it keeps only when it shows its step (on a narrow Board it may show its list): the entry is kept, and shown
      const drawn = storyShown ? false : areaNodes.some((areaNode) => matchesTarget(areaNode.id, pendingJump.nodeId));
      const place = drawn || !activeArea ? null : placeOf(activeArea, pendingJump.nodeId, areaCanvasSize);
      if (!drawn && (!place || jumpFramesRef.current >= JUMP_FRAMES)) {
        clearJump();
        backButtonRef.current?.focus({ preventScroll: true });
        return;
      }
      if (place && 'tab' in place && place.tab) chooseTab(pendingJump.areaId, place.tab);
      if (place && (place.row !== openRef.current.rowId || (place.row !== null && place.page !== openRef.current.page))) {
        openRef.current = { rowId: place.row, page: place.page };
        setOpenState(place.row ? { areaId: pendingJump.areaId, rowId: place.row, page: place.page } : null);
      }
      if (jumpFramesRef.current >= JUMP_FRAMES) {
        clearJump();
        backButtonRef.current?.focus({ preventScroll: true });
        return;
      }
      const frame = requestAnimationFrame(() => {
        jumpFramesRef.current += 1;
        setJumpTick((tick) => tick + 1);
      });
      return () => cancelAnimationFrame(frame);
    }

    const jump = pendingJump;
    clearJump();

    const actualId = nodeEl.dataset.id ?? jump.nodeId;
    // Trigger node highlight
    setHighlightedNode({ id: actualId, request: jump.request });

    // Select thread (the add of a note only lights the note: a selected thread dims everything else). A story draws no threads, so a
    // jump into one only lights the card: else the first Escape would be spent clearing a thread nobody can see (AS1 fix 1, B2)
    setThreadSelectedId(jump.lightOnly || story || answerDoc ? null : actualId);

    // A story is a page that scrolls (a canvas never does): the card is brought into view first
    if (story || answerDoc) nodeEl.scrollIntoView({ block: 'nearest' });
    // The cards are not stops of their own (nothing is moved here), so the keyboard goes to the card's first control, or to the card itself
    const inner = firstControl(nodeEl);
    if (!inner && nodeEl.tabIndex < 0) nodeEl.tabIndex = -1;
    const cardFocusEl = nodeEl.tabIndex >= 0 ? nodeEl : (inner ?? nodeEl);

    if (jump.readerTarget) {
      const openerEl = firstControl(nodeEl, 'button') ?? cardFocusEl;
      openInReader(jump.readerTarget, openerEl);
    } else {
      focusingRef.current = true;
      cardFocusEl.focus({ preventScroll: true });
      focusingRef.current = false;
    }
  }, [
    pendingJump,
    stepped?.phase,
    activeArea,
    areaReady,
    areaInstance,
    areaCanvasSize,
    areaCanvasContainer,
    areaNodes,
    jumpTick,
    openInReader,
    clearJump,
    story,
    answerDoc,
    storyShown,
    placeOf,
    setHighlightedNode,
    chooseTab,
    openRef,
    setOpenState,
    setThreadSelectedId,
    setJumpTick,
    jumpFramesRef,
    backButtonRef,
    focusingRef,
  ]);
}
