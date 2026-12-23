/**
 * The overview's cards and lines, laid out for the size of the stage, and the fold for the Areas that do not fit.
 */

import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import type { BoardArea, OverviewNode } from './areas/types.js';
import type { BoardView } from './boardData.js';
import { compactFocusCard, overviewEdges, overviewPlan } from './overview/plan.js';

interface OverviewLayoutOptions {
  areas: BoardArea[];
  board: BoardView | undefined;
  stageSize: { width: number; height: number };
  /** The width the stage has with nothing docked beside it. */
  stageWidth: number;
  readerBeside: boolean;
  /** Set when the person has moved the view themselves, so that it is left alone. */
  overviewTakenRef: RefObject<boolean>;
  returnedAreaRef: RefObject<string | null>;
}

export function useOverviewLayout({ areas, board, stageSize, stageWidth, readerBeside, overviewTakenRef, returnedAreaRef }: OverviewLayoutOptions) {
  // The Areas folded into the overview's last row, shown (not saved)
  const [foldOpen, setFoldOpen] = useState(false);

  // The focus card is compact or not by the stage with no reader docked beside it, so a reader opening or closing never changes the card
  const compactHero = compactFocusCard(stageSize, readerBeside ? Math.max(stageSize.width, stageWidth) : undefined);
  const overview = useMemo(() => overviewPlan(areas, stageSize, { expanded: foldOpen, compact: compactHero }), [areas, stageSize, foldOpen, compactHero]);
  const toggleFold = useCallback(() => {
    // The rows are laid out again and the view follows them
    overviewTakenRef.current = false;
    returnedAreaRef.current = null;
    setFoldOpen((open) => !open);
  }, [overviewTakenRef, returnedAreaRef]);
  const overviewNodes = useMemo<OverviewNode[]>(
    () => overview.nodes.map((node): OverviewNode => (node.type === 'areaFold' ? { ...node, data: { ...node.data, onToggle: toggleFold } } : node)),
    [overview.nodes, toggleFold],
  );
  const overviewLines = useMemo(() => overviewEdges(areas, overviewNodes, board?.links ?? []), [areas, overviewNodes, board?.links]);
  // Only rows and small cards fold, and only they scroll: a form without a fold (or one that fits every Area) leaves the folded Areas as they were
  const foldNode = overview.nodes.find((node) => node.type === 'areaFold');
  const foldKind = foldNode?.data?.kind;
  const prevFoldKind = useRef(foldKind);
  useEffect(() => {
    if (!foldNode && foldOpen) {
      // The fold went away by itself (the window grew): the view is laid out again, as when the person closes it
      overviewTakenRef.current = false;
      setFoldOpen(false);
    } else if (prevFoldKind.current === 'more' && foldKind === 'done' && foldOpen) {
      overviewTakenRef.current = false;
      setFoldOpen(false);
    }
    prevFoldKind.current = foldKind;
  }, [foldNode, foldKind, foldOpen, overviewTakenRef]);

  return { overview, overviewNodes, overviewLines, foldOpen, setFoldOpen };
}
