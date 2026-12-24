/**
 * "Open plan & sources", asked for from outside the Board: shows the overview, opens the editor when there is no Assignment yet, and puts
 * the keyboard there.
 */

import { useEffect, useState, type RefObject } from 'react';
import { BOARD_OVERVIEW_REQUEST_MS, boardOverviewRequests, isLiveOverviewRequest, type useBoardOverviewRequest } from '../workspace-shell/openRequests.js';
import { assignmentCardView, hasAssignmentContent } from './assignmentCardView.js';
import type { SteppedState } from './boardState.js';
import type { useBoardSources } from './useBoardSources.js';

interface PlanRequestOptions {
  workspaceId: string;
  active: boolean;
  root: RefObject<HTMLDivElement | null>;
  overviewRequest: ReturnType<typeof useBoardOverviewRequest>;
  guidance: ReturnType<typeof useBoardSources>['guidance'];
  areasLoading: boolean;
  /** The Board is drawn, not only laid out. */
  shown: boolean;
  readerOpen: boolean;
  stepped: SteppedState;
  steppedRef: RefObject<SteppedState>;
  closeReader: () => void;
  stepOut: () => void;
}

/** Whether the empty Assignment's editor is to open now. */
export function usePlanRequest({ workspaceId, active, root, overviewRequest, guidance, areasLoading, shown, readerOpen, stepped, steppedRef, closeReader, stepOut }: PlanRequestOptions): boolean {
  // "Open plan & sources" leaves any Area or reader behind. With no saved Assignment row,
  // the same shortcut reveals the existing editor after the overview becomes interactive.
  const emptyAssignment = Boolean(overviewRequest && guidance.data && !hasAssignmentContent(assignmentCardView(guidance.data)));
  const overviewReady = !stepped && !readerOpen && !areasLoading && shown;
  const openEmptyAssignment = Boolean(active && overviewRequest && !overviewRequest.request.acted && emptyAssignment
    && overviewReady && isLiveOverviewRequest(overviewRequest.request.at));
  // A deadline keeps a late chat attachment from taking the keyboard as the plan opens.
  const [overviewFocusUntil, setOverviewFocusUntil] = useState<number | null>(null);
  useEffect(() => {
    if (!overviewRequest || !active) return;
    if (!isLiveOverviewRequest(overviewRequest.request.at)) {
      boardOverviewRequests.acknowledge(workspaceId, overviewRequest.id);
      return;
    }
    if (!emptyAssignment) {
      if (guidance.isPending) return;
      boardOverviewRequests.acknowledge(workspaceId, overviewRequest.id);
    }
    closeReader();
    if (steppedRef.current?.phase === 'open') stepOut();
    else if (emptyAssignment) {
      if (overviewReady) boardOverviewRequests.acknowledge(workspaceId, overviewRequest.id);
    } else if (!steppedRef.current && !overviewRequest.request.acted) {
      setOverviewFocusUntil(overviewRequest.request.at + BOARD_OVERVIEW_REQUEST_MS);
    }
  }, [overviewRequest, active, workspaceId, emptyAssignment, guidance.isPending, overviewReady, closeReader, stepOut, steppedRef]);
  useEffect(() => {
    if (!active || stepped) setOverviewFocusUntil(null);
  }, [active, stepped]);
  useEffect(() => {
    if (overviewFocusUntil === null || !active || stepped || areasLoading) return;
    let frame = 0;
    let tries = 0;
    let rested = 0;
    const done = () => setOverviewFocusUntil(null);
    // The chat's terminal takes the keyboard when it attaches, a moment after this: that is beaten. A person acting (a press or a key
    // anywhere) ends the wish at once, and so does the keyboard resting in the Board for a few frames.
    const acted = () => done();
    document.addEventListener('pointerdown', acted, true);
    document.addEventListener('keydown', acted, true);
    const attempt = () => {
      if (Date.now() > overviewFocusUntil) { done(); return; }
      const plane = document.getElementById('board-overview');
      const usable = (el: HTMLElement | null | undefined) => (el && !el.closest('[inert]') ? el : null);
      const target = usable(plane?.querySelector<HTMLElement>('.react-flow')) ?? usable(plane?.querySelector<HTMLElement>('button'));
      const held = document.activeElement;
      const free = !held || held === document.body || Boolean(held.closest('[role="region"][aria-label="CLI Chat"]'));
      const inBoard = Boolean(root.current?.contains(held));
      if (!free && !inBoard) { done(); return; }
      if (target && free) target.focus({ preventScroll: true });
      rested = root.current?.contains(document.activeElement) ? rested + 1 : 0;
      tries += 1;
      // Resting in the Board for a few frames is not enough while the terminal may still attach: wait out a short grace first.
      if ((rested >= 30 && tries >= 30) || tries > 90) { done(); return; }
      frame = requestAnimationFrame(attempt);
    };
    frame = requestAnimationFrame(attempt);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener('pointerdown', acted, true);
      document.removeEventListener('keydown', acted, true);
    };
  }, [overviewFocusUntil, active, stepped, areasLoading, root]);

  return openEmptyAssignment;
}
