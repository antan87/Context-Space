/**
 * What the open Area shows: a story to read, an answer, or rows of cards on the canvas, for the row, page and tab that are open.
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { PlanFileView } from '../plan/planFile.js';
import type { WhatsNewView } from '../plan/whatsNew.js';
import type { BoardArea } from './areas/types.js';
import { areaStory, isStoryArea, keptEntry, storyDrawn, storyPlace } from './areaStory.js';
import type { BoardView } from './boardData.js';
import { boardEdges, oneLinePerPair, type BoardNode } from './boardLayout.js';
import { areaLayout, areaPlace, areaRowIds, areaRows } from './boardRows.js';
import type { SteppedState } from './boardState.js';
import type { useOpenRow } from './useOpenRow.js';
import { useTimeFormat } from '../../lib/time.js';

interface AreaContentOptions extends Pick<ReturnType<typeof useOpenRow>, 'openState' | 'setOpenState' | 'openRow' | 'openPage' | 'looseTab' | 'setTabState'> {
  stepped: SteppedState;
  activeArea: BoardArea | undefined;
  board: BoardView | undefined;
  boardNewsView: WhatsNewView | undefined;
  planChanges: PlanFileView['changes'] | undefined;
  areaCanvasContainer: HTMLElement | null;
  areaCanvasSize: { width: number; height: number };
}

export function useAreaContent({
  stepped, activeArea, board, boardNewsView, planChanges, areaCanvasContainer, areaCanvasSize,
  openState, setOpenState, openRow, openPage, looseTab, setTabState,
}: AreaContentOptions) {
  const timeFormat = useTimeFormat();
  const steppedAreaId = stepped?.areaId;
  // The tab that shows when none was chosen is decided once, when the row first shows with tabs, and held: a picture arriving later does not turn it
  const looseDefault = useMemo(
    () => (stepped && activeArea ? areaRows(activeArea, { news: boardNewsView }).find((row) => row.tabs)?.tabs?.first : undefined),
    [stepped, activeArea, boardNewsView],
  );
  useEffect(() => {
    if (!steppedAreaId || !looseDefault) return;
    setTabState((curr) => (curr && curr.areaId === steppedAreaId ? curr : { areaId: steppedAreaId, tab: looseDefault }));
  }, [steppedAreaId, looseDefault, setTabState]);

  // The rows are laid out for the canvas as it is: what the reader docked beside it leaves
  const areaReady = areaCanvasSize.width > 0 && areaCanvasSize.height > 0;
  // An Area of the plan is read as a story (AreaStory): its steps as a list and one step large, in place of the rows
  const story = useMemo(
    () => (activeArea && isStoryArea(activeArea) ? areaStory(activeArea, { changes: planChanges, news: boardNewsView, timeFormat }) : null),
    [activeArea, planChanges, boardNewsView, timeFormat],
  );
  const storyHasSteps = story?.entries.some((entry) => entry.kind === 'step');
  // An answer from explain/ is read as a page too (AnswerDocument), not as rows of cards on the canvas
  const answerDoc = activeArea?.data.kind === 'questions' && activeArea.answer ? activeArea.answer : null;
  // The arrival choice is made once per opening. A live refresh can update that entry or remove it, but cannot choose another for it.
  const [storyChoice, setStoryChoice] = useState<{ areaId: string; requested: string | null; entry: string | null } | null>(null);
  const sameStory = storyChoice !== null && storyChoice.areaId === activeArea?.id;
  const previous = sameStory && storyChoice.requested === openRow ? storyChoice.entry : null;
  const storyEntry = story ? keptEntry(story, openRow, previous) : null;
  if (story && activeArea) {
    if (!sameStory || storyChoice.requested !== openRow || storyChoice.entry !== storyEntry) {
      setStoryChoice({ areaId: activeArea.id, requested: openRow, entry: storyEntry });
    }
  } else if (storyChoice) setStoryChoice(null);
  const storyRef = useRef(story);
  useLayoutEffect(() => { storyRef.current = story; }, [story]);
  const areaDrawn = useMemo(() => {
    if (!activeArea || !areaReady || isStoryArea(activeArea)) return { nodes: [] as BoardNode[], open: null };
    const { nodes, open } = areaLayout(activeArea, { news: boardNewsView, size: areaCanvasSize, openRow, page: openPage, ...(looseTab ? { tab: looseTab } : {}) });
    return { nodes: nodes.map((node) => (node.width !== undefined && node.height !== undefined ? { ...node, measured: { width: node.width, height: node.height } } : node) as BoardNode[][number]), open };
  }, [activeArea, areaReady, boardNewsView, areaCanvasSize, openRow, openPage, looseTab]);
  const areaNodes = areaDrawn.nodes;
  const areaOpen = areaDrawn.open;
  const rowIds = useMemo(() => (story ? story.entries.map((entry) => entry.id) : activeArea && areaReady ? areaRowIds(activeArea, { news: boardNewsView, size: areaCanvasSize }) : []), [story, activeArea, areaReady, boardNewsView, areaCanvasSize]);
  /** Whether a node is drawn now: on the canvas, or in the step the story shows. */
  const storyShown = useMemo(() => (story ? storyDrawn(story, storyEntry, activeArea?.id) : null), [story, storyEntry, activeArea?.id]);
  const isDrawn = useCallback((id: string) => (storyShown ? storyShown.has(id) : areaNodes.some((areaNode) => areaNode.id === id)), [storyShown, areaNodes]);
  /** Where a node is in an Area: the row and page that draw it, or in a story the entry that holds it. */
  const placeOf = useCallback((area: BoardArea, nodeId: string, size: { width: number; height: number }) => {
    if (!isStoryArea(area)) return areaPlace(area, { news: boardNewsView, size }, nodeId);
    const told = area.id === activeArea?.id && storyRef.current ? storyRef.current : areaStory(area, { changes: planChanges, news: boardNewsView, timeFormat });
    const entry = storyPlace(told, nodeId, area.id);
    return entry ? { row: entry, page: 0 } : null;
  }, [boardNewsView, activeArea?.id, planChanges, timeFormat]);

  // A row that is no longer there (a live change took its things away), or a page past the end, is let go at once, so Escape works on the first press
  useEffect(() => {
    if (!openState || openState.areaId !== steppedAreaId || !areaReady || !activeArea) return;
    if (!rowIds.includes(openState.rowId)) {
      // Keep the story's replacement when releasing a request whose entry has disappeared.
      if (story) setStoryChoice({ areaId: activeArea.id, requested: null, entry: storyEntry });
      setOpenState(null);
    } else if (areaOpen && areaOpen.page !== openState.page) setOpenState({ ...openState, page: areaOpen.page });
  }, [openState, steppedAreaId, areaReady, activeArea, rowIds, areaOpen, story, storyEntry, setOpenState]);

  const areaEdges = useMemo(() => oneLinePerPair(boardEdges(areaNodes, board?.links ?? [])), [areaNodes, board]);
  // Inside an Area a line is drawn only for a card the pointer is on or the keyboard is in (`data-lit`, see features/board/board.css). This sets the attribute on the
  // lines in the DOM and keeps no state: a render on every hover or focus would move things under a press in progress.
  const litNodes = useRef<{ pointed: string | null; focused: string | null }>({ pointed: null, focused: null });
  const lightAreaEdges = useCallback((change: Partial<{ pointed: string | null; focused: string | null }>) => {
    litNodes.current = { ...litNodes.current, ...change };
    const { pointed, focused } = litNodes.current;
    for (const el of Array.from(areaCanvasContainer?.querySelectorAll<SVGElement>('.react-flow__edge') ?? [])) {
      const id = el.getAttribute('data-id') || el.id?.replace(/^react-flow__edge-/, '');
      const edge = areaEdges.find((entry) => entry.id === id);
      const lit = Boolean(edge) && [pointed, focused].some((node) => node !== null && (edge!.source === node || edge!.target === node));
      el.toggleAttribute('data-lit', lit);
    }
  }, [areaCanvasContainer, areaEdges]);
  // The lines are drawn again when the rows change: what was lit is lit again
  useLayoutEffect(() => { lightAreaEdges({}); }, [lightAreaEdges, areaNodes]);

  return { areaReady, story, storyHasSteps, storyEntry, storyShown, storyRef, answerDoc, areaNodes, areaEdges, isDrawn, placeOf, lightAreaEdges };
}
