/**
 * Lays the Areas out on the overview: as cards, small cards or lines, whichever fits the room, and the lines between them.
 */

import type { Edge } from '@xyflow/react';
import type { BoardLink } from '../boardData.js';
import { nodeResolver, sidesBetween, type Rect } from '../boardLayout.js';
import type { AreaFoldNode, AreaNode, BoardArea, OverviewNode, Size, Viewport } from '../areas/types.js';
import { AREA_MINI, AREA_ROW, AREA_SIZE, cardLines, fitHeroCard, heroCardHeight, OVERVIEW_INSET } from './sizes.js';
import { areasIn, doneFoldLabels, foldedWork, keepAnswersWithTheirArea, OVERVIEW_FOLD, partitionOverviewTiers } from './tiers.js';

/** The room the overview's Areas have, in px of the stage: the stage less its insets. */
function overviewRoom(size: Size) {
  return { x: OVERVIEW_INSET.side, width: Math.max(1, size.width - 2 * OVERVIEW_INSET.side), top: OVERVIEW_INSET.top, height: Math.max(1, size.height - OVERVIEW_INSET.top - OVERVIEW_INSET.bottom) };
}

export interface OverviewPlan {
  form: 'cards' | 'minis' | 'rows';
  nodes: OverviewNode[];
  /** Where the view stands to show every node whole, or null while the stage has no size. */
  viewport: Viewport | null;
}

const FIXED = { draggable: false, selectable: false, connectable: false, deletable: false } as const;

/**
 * The stage is compact when it is narrow (the board beside the terminal) or short: the focus Area then has no thumbnails and
 * one line of steps, and the Areas under it keep the room. A wide, tall stage keeps the whole focus card.
 */
export const COMPACT_STAGE = { width: 700, height: 560 } as const;
export const isCompactStage = (room: { width: number; height: number }) => room.width < COMPACT_STAGE.width || room.height < COMPACT_STAGE.height;

/**
 * Whether the overview's focus card is compact, for a stage of this size. A reader docked beside the overview narrows the stage, but
 * opening or closing it must never change the focus card (the thumbnail that was pressed would vanish), so the width is the one the stage
 * has with no reader docked (`undockedWidth`) when there is one.
 */
export function compactFocusCard(stage: Size, undockedWidth?: number): boolean {
  return isCompactStage(overviewRoom({ width: undockedWidth ?? stage.width, height: stage.height }));
}

/**
 * Lays out Level 0: clear tiers top to bottom, all on one screen with no scrolling or panning:
 * 1. The focus Area, large (hero card: title, Now/Next up step, next two open steps, pictures, counts, question count)
 * 2. Waits for you: Areas holding a question, with the question's first words
 * 3. Moved since you looked: Areas with something new from news data ("2 commits, 1 picture")
 * 4. Everything else still open: small quiet rows or small cards in plan order, each with title, next open step, and 0 of 4
 * 5. Done: folded into one line ("1 done"), which opens in place
 *
 * Rules: each Area appears once, in the first tier that fits it. Tier 4 preserves plan order.
 * Pure: the form and layout follow from the stage's size and the Areas.
 */
export function overviewPlan(areas: BoardArea[], size: Size, options: { expanded?: boolean; compact?: boolean } = {}): OverviewPlan {
  if (areas.length === 0) return { form: 'cards', nodes: [], viewport: null };
  if (size.width <= 0 || size.height <= 0) {
    const cols = Math.min(areas.length, 3);
    const lines = cardLines(areas, cols);
    const nodes = areas.map((area, index): AreaNode => {
      const line = Math.floor(index / cols);
      const height = lines[line]!;
      return {
        id: area.id,
        type: 'area',
        position: { x: (index % cols) * (AREA_SIZE.width + AREA_SIZE.gapX), y: lines.slice(0, line).reduce((sum, above) => sum + above + AREA_SIZE.gapY, 0) },
        width: AREA_SIZE.width,
        height,
        measured: { width: AREA_SIZE.width, height },
        data: area.data,
        ...FIXED,
      };
    });
    return { form: 'cards', nodes, viewport: null };
  }

  const room = overviewRoom(size);

  if (areas.length === 1) {
    const area = areas[0]!;
    const heroWidth = Math.min(room.width, AREA_SIZE.width);
    const { height, config } = fitHeroCard(area.data, heroWidth, room.height);
    const x = room.x + Math.floor((room.width - heroWidth) / 2);
    const y = room.top + Math.floor((room.height - height) / 2);
    const node: AreaNode = {
      id: area.id,
      type: 'area',
      position: { x, y },
      width: heroWidth,
      height,
      measured: { width: heroWidth, height },
      data: { ...area.data, ...config, tier: 1 },
      ...FIXED,
    };
    return { form: 'cards', nodes: [node], viewport: { x: 0, y: 0, zoom: 1 } };
  }

  const tiers = partitionOverviewTiers(areas);
  const foldCheckpointCounts = doneFoldLabels(tiers.tier5);
  const miniMaxCols = Math.floor((room.width + AREA_MINI.gap) / (AREA_MINI.minWidth + AREA_MINI.gap));

  // If the stage is too narrow for 2 columns of small cards, or too short for a hero card, or no active focus Area with waiting questions, use rows
  if (miniMaxCols < 2 || room.height < 150 || (tiers.tier1.length === 0 && tiers.tier2.length > 0)) {
    const step = AREA_ROW.height + AREA_ROW.gap;

    // If stage is too short (< 150) or there's no active focus Area (all done), draw all rows
    if (room.height < 150 || tiers.tier1.length === 0) {
      const perCol = Math.max(1, Math.floor((room.height + AREA_ROW.gap) / step));
      const maxCols = Math.max(1, Math.floor((room.width + AREA_ROW.gapX) / (AREA_ROW.minWidth + AREA_ROW.gapX)));
      const totalSlots = perCol * maxCols;
      const hasDone = tiers.tier5.length > 0;

      const totalOpen = (tiers.tier1[0] ? 1 : 0) + tiers.tier2.length + tiers.tier3.length + tiers.tier4.length;
      const needFold = hasDone || totalOpen > totalSlots;
      const maxRowSlots = needFold ? Math.max(0, totalSlots - 1) : totalSlots;

      let rem = maxRowSlots;
      const shutTier1 = tiers.tier1[0] && rem > 0 ? (rem--, [tiers.tier1[0]]) : [];
      const shutTier2 = keepAnswersWithTheirArea(tiers.tier2, rem); rem = Math.max(0, rem - shutTier2.length); if (shutTier2.length < tiers.tier2.length) rem = 0; // a group that overflows keeps its spare slots from the plainer ones
      const shutTier3 = keepAnswersWithTheirArea(tiers.tier3, rem); rem = Math.max(0, rem - shutTier3.length); if (shutTier3.length < tiers.tier3.length) rem = 0; // a group that overflows keeps its spare slots from the plainer ones
      const shutTier4 = keepAnswersWithTheirArea(tiers.tier4, rem);

      const overflowWaiting = tiers.tier2.length - shutTier2.length;
      const overflowTier3 = tiers.tier3.length - shutTier3.length;
      const overflowTier4 = tiers.tier4.length - shutTier4.length;
      const overflowTier1 = tiers.tier1[0] && shutTier1.length === 0 ? 1 : 0;
      const overflowOtherOpen = overflowTier1 + overflowTier3 + overflowTier4;
      const overflowOpen = overflowWaiting + overflowOtherOpen;
      const overflowDone = hasDone ? tiers.tier5.length : 0;
      const hasFold = overflowOpen + overflowDone > 0;
      // The labels count Areas: an answer standing beside its Area is not one
      const waitingAreas = areasIn(tiers.tier2.slice(shutTier2.length));
      const { moreCount: otherOpen, doneCount, ...doneLabels } = foldedWork(tiers, shutTier3.length, shutTier4.length);
      const moreCount = otherOpen + overflowTier1;
      const foldDisplayCount = waitingAreas + moreCount + doneCount || overflowOpen + overflowDone;

      const rowItems: { area: BoardArea; tier: 1 | 2 | 3 | 4 | 5 }[] = options.expanded
        ? [
            ...tiers.tier1.map((area) => ({ area, tier: 1 as const })),
            ...tiers.tier2.map((area) => ({ area, tier: 2 as const })),
            ...tiers.tier3.map((area) => ({ area, tier: 3 as const })),
            ...tiers.tier4.map((area) => ({ area, tier: 4 as const })),
            ...tiers.tier5.map((area) => ({ area, tier: 5 as const })),
          ]
        : [
            ...shutTier1.map((area) => ({ area, tier: 1 as const })),
            ...shutTier2.map((area) => ({ area, tier: 2 as const })),
            ...shutTier3.map((area) => ({ area, tier: 3 as const })),
            ...shutTier4.map((area) => ({ area, tier: 4 as const })),
          ];

      const shutCount = shutTier1.length + shutTier2.length + shutTier3.length + shutTier4.length + (hasFold ? 1 : 0);
      const actualCols = Math.min(maxCols, Math.max(1, Math.ceil(shutCount / perCol)));
      const colWidth = Math.min(AREA_ROW.maxWidth, Math.floor((room.width - (actualCols - 1) * AREA_ROW.gapX) / actualCols));
      const totalWidth = actualCols * colWidth + (actualCols - 1) * AREA_ROW.gapX;
      const startX = room.x + Math.floor((room.width - totalWidth) / 2);

      const nodes: OverviewNode[] = [];
      rowItems.forEach(({ area, tier }, index) => {
        const c = index % actualCols;
        const r = Math.floor(index / actualCols);
        nodes.push({
          id: area.id,
          type: 'areaRow',
          position: { x: startX + c * (colWidth + AREA_ROW.gapX), y: r * step },
          width: colWidth,
          height: AREA_ROW.height,
          measured: { width: colWidth, height: AREA_ROW.height },
          data: { ...area.data, tier },
          ...FIXED,
        });
      });

      if (hasFold) {
        const foldIndex = rowItems.length;
        const c = foldIndex % actualCols;
        const r = Math.floor(foldIndex / actualCols);
        nodes.push({
          id: OVERVIEW_FOLD,
          type: 'areaFold',
          position: { x: startX + c * (colWidth + AREA_ROW.gapX), y: r * step },
          width: colWidth,
          height: AREA_ROW.height,
          measured: { width: colWidth, height: AREA_ROW.height },
          data: {
            ...doneLabels,
            count: foldDisplayCount,
            kind: waitingAreas + moreCount === 0 && doneCount > 0 ? 'done' : 'more',
            ...(waitingAreas > 0
              ? {
                  waitingCount: waitingAreas,
                  ...(moreCount > 0 ? { moreCount } : {}),
                  ...(doneCount > 0 ? { doneCount } : {}),
                }
              : (moreCount > 0 && doneCount > 0 ? { moreCount, doneCount } : {})),
            expanded: options.expanded ?? false,
          },
          ...FIXED,
        });
      }

      return { form: 'rows', nodes, viewport: { x: 0, y: room.top, zoom: 1 } };
    }

    // Narrow stage (e.g. 420 pane or phone) with sufficient height: Tier 1 is hero card (with Now step alone), lower tiers are rows
    const focusArea = tiers.tier1[0]!;
    const heroWidth = Math.min(room.width, 560);
    const hasDone = tiers.tier5.length > 0;

    // In 420 pane or very short window: focus Area drops to Now step alone
    const minLowerSpace = 8 + step + (hasDone || tiers.tier4.length > 0 ? step : 0);
    const maxAvailableForHero = Math.max(100, room.height - minLowerSpace);
    const { config: heroConfig } = fitHeroCard(focusArea.data, heroWidth, maxAvailableForHero);
    const narrowStepLimit = (focusArea.data.openSteps && focusArea.data.openSteps.length > 0) ? 1 : 0;
    const finalHeroConfig = {
      ...heroConfig,
      heroOpenStepLimit: Math.min(narrowStepLimit, heroConfig.heroOpenStepLimit),
      heroShowPictures: false,
      heroShowPreview: false,
    };
    const finalHeroHeight = heroCardHeight(focusArea.data, {
      width: heroWidth,
      showPictures: false,
      showPreview: false,
      showFooter: finalHeroConfig.heroShowFooter,
      openStepLimit: finalHeroConfig.heroOpenStepLimit,
    });

    const heroX = room.x + Math.floor((room.width - heroWidth) / 2);
    const heroY = 0;
    const heroNode: AreaNode = {
      id: focusArea.id,
      type: 'area',
      position: { x: heroX, y: heroY },
      width: heroWidth,
      height: finalHeroHeight,
      measured: { width: heroWidth, height: finalHeroHeight },
      data: { ...focusArea.data, ...finalHeroConfig, tier: 1 },
      ...FIXED,
    };

    const tierGapY = 8;
    const startY = heroY + finalHeroHeight + tierGapY;
    const availableHeight = Math.max(1, room.height - startY);
    const perCol = Math.max(1, Math.floor((availableHeight + AREA_ROW.gap) / step));
    const totalSlots = perCol;

    const totalOpenLower = tiers.tier2.length + tiers.tier3.length + tiers.tier4.length;
    const needFold = hasDone || totalOpenLower > totalSlots;
    const maxRowSlots = needFold ? Math.max(0, totalSlots - 1) : totalSlots;

    let rem = maxRowSlots;
    const shutTier2 = keepAnswersWithTheirArea(tiers.tier2, rem); rem = Math.max(0, rem - shutTier2.length); if (shutTier2.length < tiers.tier2.length) rem = 0; // a group that overflows keeps its spare slots from the plainer ones
    const shutTier3 = keepAnswersWithTheirArea(tiers.tier3, rem); rem = Math.max(0, rem - shutTier3.length); if (shutTier3.length < tiers.tier3.length) rem = 0; // a group that overflows keeps its spare slots from the plainer ones
    const shutTier4 = keepAnswersWithTheirArea(tiers.tier4, rem);

    const overflowWaiting = tiers.tier2.length - shutTier2.length;
    const overflowTier3 = tiers.tier3.length - shutTier3.length;
    const overflowTier4 = tiers.tier4.length - shutTier4.length;
    const overflowOtherOpen = overflowTier3 + overflowTier4;
    const overflowOpen = overflowWaiting + overflowOtherOpen;
    const overflowDone = hasDone ? tiers.tier5.length : 0;
    const hasFold = overflowOpen + overflowDone > 0;
    // The labels count Areas: an answer standing beside its Area is not one
    const waitingAreas = areasIn(tiers.tier2.slice(shutTier2.length));
    const { moreCount, doneCount, ...doneLabels } = foldedWork(tiers, shutTier3.length, shutTier4.length);
    const foldDisplayCount = waitingAreas + moreCount + doneCount || overflowOpen + overflowDone;

    const colWidth = Math.min(AREA_ROW.maxWidth, room.width);
    const startX = room.x + Math.floor((room.width - colWidth) / 2);

    const rowItems: { area: BoardArea; tier: 2 | 3 | 4 | 5 }[] = options.expanded
      ? [
          ...tiers.tier2.map((area) => ({ area, tier: 2 as const })),
          ...tiers.tier3.map((area) => ({ area, tier: 3 as const })),
          ...tiers.tier4.map((area) => ({ area, tier: 4 as const })),
          ...tiers.tier5.map((area) => ({ area, tier: 5 as const })),
        ]
      : [
          ...shutTier2.map((area) => ({ area, tier: 2 as const })),
          ...shutTier3.map((area) => ({ area, tier: 3 as const })),
          ...shutTier4.map((area) => ({ area, tier: 4 as const })),
        ];

    const nodes: OverviewNode[] = [heroNode];
    rowItems.forEach(({ area, tier }, index) => {
      nodes.push({
        id: area.id,
        type: 'areaRow',
        position: { x: startX, y: startY + index * step },
        width: colWidth,
        height: AREA_ROW.height,
        measured: { width: colWidth, height: AREA_ROW.height },
        data: { ...area.data, tier },
        ...FIXED,
      });
    });

    if (hasFold) {
      nodes.push({
        id: OVERVIEW_FOLD,
        type: 'areaFold',
        position: { x: startX, y: startY + rowItems.length * step },
        width: colWidth,
        height: AREA_ROW.height,
        measured: { width: colWidth, height: AREA_ROW.height },
        data: {
          ...doneLabels,
          count: foldDisplayCount,
          kind: waitingAreas + moreCount === 0 && doneCount > 0 ? 'done' : 'more',
          ...(waitingAreas > 0
            ? {
                waitingCount: waitingAreas,
                ...(moreCount > 0 ? { moreCount } : {}),
                ...(doneCount > 0 ? { doneCount } : {}),
              }
            : (moreCount > 0 && doneCount > 0 ? { moreCount, doneCount } : {})),
          expanded: options.expanded ?? false,
        },
        ...FIXED,
      });
    }

    return { form: 'rows', nodes, viewport: { x: 0, y: room.top, zoom: 1 } };
  }

  // Case: All areas are Done (tier1 is empty)
  if (tiers.tier1.length === 0) {
    const doneAreas = tiers.tier5;
    const totalCount = areasIn(doneAreas) || doneAreas.length;
    if (!options.expanded) {
      const foldWidth = Math.min(room.width, 560);
      const foldX = room.x + Math.floor((room.width - foldWidth) / 2);
      const foldY = Math.floor((room.height - 36) / 2);
      const foldNode: AreaFoldNode = {
        id: OVERVIEW_FOLD,
        type: 'areaFold',
        position: { x: foldX, y: foldY },
        width: foldWidth,
        height: 36,
        measured: { width: foldWidth, height: 36 },
        data: { ...foldCheckpointCounts, count: totalCount, kind: 'done', expanded: false },
        ...FIXED,
      };
      return { form: 'minis', nodes: [foldNode], viewport: { x: 0, y: room.top, zoom: 1 } };
    }

    const miniMaxCols = Math.floor((room.width + AREA_MINI.gap) / (AREA_MINI.minWidth + AREA_MINI.gap));
    const foldHeight = 36;
    const foldGap = 8;
    const cardAreaHeight = room.height - (foldHeight + foldGap);

    let bestGrid: { cols: number; width: number; height: number } | null = null;
    for (let cols = 2; cols <= miniMaxCols; cols++) {
      const width = Math.min(AREA_MINI.maxWidth, Math.floor((room.width - (cols - 1) * AREA_MINI.gap) / cols));
      const lines = Math.ceil(totalCount / cols);
      const height = Math.min(AREA_MINI.maxHeight, Math.floor((cardAreaHeight - (lines - 1) * AREA_MINI.gap) / lines));
      if (height < AREA_MINI.minHeight) continue;
      if (height >= AREA_MINI.comfyHeight) { bestGrid = { cols, width, height }; break; }
      if (!bestGrid || height > bestGrid.height) bestGrid = { cols, width, height };
    }

    if (bestGrid) {
      const { cols, width, height } = bestGrid;
      const gap = AREA_MINI.gap;
      const totalWidth = cols * width + (cols - 1) * gap;
      const startX = room.x + Math.floor((room.width - totalWidth) / 2);
      const tierY = 0;
      const nodes: OverviewNode[] = [];
      doneAreas.forEach((area, index) => {
        const c = index % cols;
        const r = Math.floor(index / cols);
        nodes.push({
          id: area.id,
          type: 'areaMini',
          position: { x: startX + c * (width + gap), y: tierY + r * (height + gap) },
          width,
          height,
          measured: { width, height },
          data: { ...area.data, tier: 5 },
          ...FIXED,
        });
      });
      const lines = Math.ceil(totalCount / cols);
      const foldY = lines > 0 ? (lines - 1) * (height + gap) + height + foldGap : 0;
      nodes.push({
        id: OVERVIEW_FOLD,
        type: 'areaFold',
        position: { x: startX, y: foldY },
        width: totalWidth,
        height: foldHeight,
        measured: { width: totalWidth, height: foldHeight },
        data: { ...foldCheckpointCounts, count: totalCount, kind: 'done', expanded: true },
        ...FIXED,
      });
      return { form: 'minis', nodes, viewport: { x: 0, y: room.top, zoom: 1 } };
    }

    // Fallback to rows when expanded
    const step = AREA_ROW.height + AREA_ROW.gap;
    const maxCols = Math.max(1, Math.floor((room.width + AREA_ROW.gapX) / (AREA_ROW.minWidth + AREA_ROW.gapX)));
    const actualCols = Math.min(maxCols, Math.max(1, Math.ceil(totalCount / 6)));
    const colWidth = Math.min(AREA_ROW.maxWidth, Math.floor((room.width - (actualCols - 1) * AREA_ROW.gapX) / actualCols));
    const totalWidth = actualCols * colWidth + (actualCols - 1) * AREA_ROW.gapX;
    const startX = room.x + Math.floor((room.width - totalWidth) / 2);
    let tierY = 0;
    const nodes: OverviewNode[] = [];
    doneAreas.forEach((area, index) => {
      const c = index % actualCols;
      const r = Math.floor(index / actualCols);
      nodes.push({
        id: area.id,
        type: 'areaRow',
        position: { x: startX + c * (colWidth + AREA_ROW.gapX), y: tierY + r * step },
        width: colWidth,
        height: AREA_ROW.height,
        measured: { width: colWidth, height: AREA_ROW.height },
        data: { ...area.data, tier: 5 },
        ...FIXED,
      });
    });
    tierY += Math.ceil(totalCount / actualCols) * step;
    nodes.push({
      id: OVERVIEW_FOLD,
      type: 'areaFold',
      position: { x: startX, y: tierY },
      width: totalWidth,
      height: AREA_ROW.height,
      measured: { width: totalWidth, height: AREA_ROW.height },
      data: { ...foldCheckpointCounts, count: totalCount, kind: 'done', expanded: true },
      ...FIXED,
    });
    return { form: 'rows', nodes, viewport: { x: 0, y: room.top, zoom: 1 } };
  }

  // Multi-area workspace with an active focus Area
  const focusArea = tiers.tier1[0]!;
  const heroWidth = Math.min(room.width, 560);
  const hasDone = tiers.tier5.length > 0;
  const foldHeight = 36;
  const foldGap = 6;

  const tierGapY = 8;
  const tier2Lines = tiers.tier2.length > 0 ? Math.ceil(tiers.tier2.length / 2) : 0;
  const tier3Lines = tiers.tier3.length > 0 ? Math.ceil(tiers.tier3.length / 2) : 0;
  const tier4Lines = tiers.tier4.length > 0 ? Math.ceil(tiers.tier4.length / 2) : 0;
  const totalLowerLines = tier2Lines + tier3Lines + tier4Lines;
  const foldReserved = (hasDone || tiers.tier4.length > 0) ? (foldHeight + foldGap) : 0;

  const allComfySpace = tierGapY + totalLowerLines * (AREA_MINI.comfyHeight + AREA_MINI.gap) + foldReserved;
  const allMinSpace = tierGapY + totalLowerLines * (AREA_MINI.minHeight + AREA_MINI.gap) + foldReserved;

  // On a short or narrow stage (the board beside the terminal) the focus Area is compact, so the Areas under it are not pushed out of sight
  const compactHero = options.compact ?? isCompactStage(room);
  const heroSteps = compactHero ? 1 : 3;
  const hero3Steps = heroCardHeight(focusArea.data, { width: heroWidth, showPictures: false, showPreview: false, showFooter: false, openStepLimit: heroSteps });
  const hero3StepsWithFooter = heroCardHeight(focusArea.data, { width: heroWidth, showPictures: false, showPreview: false, showFooter: true, openStepLimit: heroSteps });
  const heroFull = heroCardHeight(focusArea.data, { width: heroWidth, showPictures: !compactHero, showPreview: !compactHero, showFooter: true, openStepLimit: heroSteps });

  let maxAvailableForHero: number;
  if (room.height - allComfySpace >= heroFull) {
    maxAvailableForHero = room.height - allComfySpace;
  } else if (room.height - allComfySpace >= hero3StepsWithFooter) {
    maxAvailableForHero = room.height - allComfySpace;
  } else if (room.height - allMinSpace >= heroFull) {
    maxAvailableForHero = room.height - allMinSpace;
  } else if (room.height - allMinSpace >= hero3StepsWithFooter) {
    maxAvailableForHero = room.height - allMinSpace;
  } else if (room.height - allMinSpace >= hero3Steps) {
    maxAvailableForHero = room.height - allMinSpace;
  } else {
    // When lower tiers cannot all fit, Tier 4 folds into "N more" to make room for focus card's steps
    const fixedLines = tier2Lines + tier3Lines;
    const minLowerLines = Math.max(1, fixedLines + (fixedLines === 0 && tiers.tier4.length > 0 ? 1 : 0));
    const minLowerSpace = tierGapY + minLowerLines * (AREA_MINI.minHeight + AREA_MINI.gap) + foldReserved;
    const available = room.height - minLowerSpace;
    if (available >= hero3StepsWithFooter) {
      maxAvailableForHero = available;
    } else {
      maxAvailableForHero = Math.max(hero3Steps, available);
    }
  }

  const { height: heroHeight, config: heroConfig } = fitHeroCard(focusArea.data, heroWidth, maxAvailableForHero, compactHero);
  const heroX = room.x + Math.floor((room.width - heroWidth) / 2);
  const heroY = 0;

  const heroNode: AreaNode = {
    id: focusArea.id,
    type: 'area',
    position: { x: heroX, y: heroY },
    width: heroWidth,
    height: heroHeight,
    measured: { width: heroWidth, height: heroHeight },
    data: { ...focusArea.data, ...heroConfig, tier: 1 },
    ...FIXED,
  };

  let startY = heroY + heroHeight + tierGapY;
  let availableHeight = Math.max(1, room.height - startY);

  // Try small cards ('minis')
  if (miniMaxCols >= 2) {
    let bestGrid: {
      cols: number;
      width: number;
      height: number;
      shownTier4: BoardArea[];
      overflowTier4: BoardArea[];
    } | null = null;

    for (let cols = 2; cols <= miniMaxCols; cols++) {
      const width = Math.min(AREA_MINI.maxWidth, Math.floor((room.width - (cols - 1) * AREA_MINI.gap) / cols));
      // Tier 2 and 3 stand first, then the rest, as one run of cards: no card is left alone on a line with an empty half beside it
      const lead = tiers.tier2.length + tiers.tier3.length;
      const fixedLines = Math.ceil(lead / cols);

      let reservedBottom = hasDone ? (foldHeight + foldGap) : 0;
      let cardAreaHeight = availableHeight - reservedBottom;
      let maxCardLines = Math.max(0, Math.floor((cardAreaHeight + AREA_MINI.gap + 0.001) / (AREA_MINI.minHeight + AREA_MINI.gap)));

      if (maxCardLines < fixedLines) continue;

      let availableSlotsForTier4 = maxCardLines * cols - lead;
      const tier4NeededSlots = tiers.tier4.length;

      let shownTier4 = tiers.tier4;
      let overflowTier4: BoardArea[] = [];

      if (tier4NeededSlots > availableSlotsForTier4) {
        if (!hasDone) {
          reservedBottom = foldHeight + foldGap;
          cardAreaHeight = availableHeight - reservedBottom;
          maxCardLines = Math.max(0, Math.floor((cardAreaHeight + AREA_MINI.gap + 0.001) / (AREA_MINI.minHeight + AREA_MINI.gap)));
          availableSlotsForTier4 = Math.max(0, maxCardLines * cols - lead);
        }
        shownTier4 = keepAnswersWithTheirArea(tiers.tier4, Math.min(tiers.tier4.length, availableSlotsForTier4));
        overflowTier4 = tiers.tier4.slice(shownTier4.length);
      }

      const linesForSizing = Math.ceil((lead + shownTier4.length) / cols);
      const effectiveCardHeight = availableHeight - ((hasDone || overflowTier4.length > 0) ? (foldHeight + foldGap) : 0);

      const height = linesForSizing > 0
        ? Math.min(AREA_MINI.maxHeight, Math.floor((effectiveCardHeight - (linesForSizing - 1) * AREA_MINI.gap) / linesForSizing))
        : AREA_MINI.comfyHeight;

      if (height < AREA_MINI.minHeight) continue;

      const isComfy = height >= AREA_MINI.comfyHeight;
      const bestIsComfy = bestGrid && bestGrid.height >= AREA_MINI.comfyHeight;

      let isBetter = false;
      if (!bestGrid) {
        isBetter = true;
      } else if (isComfy && !bestIsComfy) {
        isBetter = true;
      } else if (isComfy && bestIsComfy) {
        isBetter = overflowTier4.length < bestGrid.overflowTier4.length ||
          (overflowTier4.length === bestGrid.overflowTier4.length && cols < bestGrid.cols);
      } else if (!isComfy && !bestIsComfy) {
        isBetter = overflowTier4.length < bestGrid.overflowTier4.length ||
          (overflowTier4.length === bestGrid.overflowTier4.length && height > bestGrid.height);
      }

      if (isBetter) {
        bestGrid = { cols, width, height, shownTier4, overflowTier4 };
      }
    }

    if (bestGrid) {
      const { cols, width, height, shownTier4, overflowTier4 } = bestGrid;
      const gap = AREA_MINI.gap;
      const totalWidth = cols * width + (cols - 1) * gap;
      const startX = room.x + Math.floor((room.width - totalWidth) / 2);

      const hasFold = hasDone || overflowTier4.length > 0;
      const foldKind: 'done' | 'more' = (overflowTier4.length === 0 && hasDone) ? 'done' : 'more';
      const doneCount = hasDone ? areasIn(tiers.tier5) : 0;
      const moreCount = areasIn(overflowTier4) || overflowTier4.length;
      const foldCount = moreCount + doneCount;

      const nodes: OverviewNode[] = [heroNode];
      // One run of cards, line by line: waiting first, then what moved, then the rest (and the finished ones when the fold is open)
      const tier4List = options.expanded ? tiers.tier4 : shownTier4;
      const run: { area: BoardArea; tier: 2 | 3 | 4 | 5 }[] = [
        ...tiers.tier2.map((area) => ({ area, tier: 2 as const })),
        ...tiers.tier3.map((area) => ({ area, tier: 3 as const })),
        ...tier4List.map((area) => ({ area, tier: 4 as const })),
        ...(options.expanded && hasDone ? tiers.tier5.map((area) => ({ area, tier: 5 as const })) : []),
      ];
      run.forEach(({ area, tier }, index) => {
        const c = index % cols;
        const r = Math.floor(index / cols);
        nodes.push({
          id: area.id,
          type: 'areaMini',
          position: { x: startX + c * (width + gap), y: startY + r * (height + gap) },
          width,
          height,
          measured: { width, height },
          data: { ...area.data, tier },
          ...FIXED,
        });
      });
      const tierY = startY + Math.ceil(run.length / cols) * (height + gap);

      // Full-width fold line at bottom
      if (hasFold) {
        const foldTop = (nodes.length > 1) ? (tierY - gap + foldGap) : tierY;
        nodes.push({
          id: OVERVIEW_FOLD,
          type: 'areaFold',
          position: { x: startX, y: foldTop },
          width: totalWidth,
          height: foldHeight,
          measured: { width: totalWidth, height: foldHeight },
          data: {
            ...foldCheckpointCounts,
            count: foldCount,
            kind: foldKind,
            ...(moreCount > 0 && doneCount > 0 ? { moreCount, doneCount } : {}),
            expanded: options.expanded ?? false,
          },
          ...FIXED,
        });
      }

      return { form: 'minis', nodes, viewport: { x: 0, y: room.top, zoom: 1 } };
    }
  }

  // Fallback to rows ('rows')
  const step = AREA_ROW.height + AREA_ROW.gap;
  const maxCols = Math.max(1, Math.floor((room.width + AREA_ROW.gapX) / (AREA_ROW.minWidth + AREA_ROW.gapX)));

  let currentHeroHeight = heroHeight;
  let currentHeroNode = heroNode;

  const actualCols = maxCols >= 2 ? 2 : 1;
  const colWidth = Math.min(AREA_ROW.maxWidth, Math.floor((room.width - (actualCols - 1) * AREA_ROW.gapX) / actualCols));
  const totalWidth = actualCols * colWidth + (actualCols - 1) * AREA_ROW.gapX;
  const startX = room.x + Math.floor((room.width - totalWidth) / 2);

  startY = heroY + currentHeroHeight + tierGapY;
  availableHeight = Math.max(1, room.height - startY);
  let perCol = Math.max(1, Math.floor((availableHeight + AREA_ROW.gap) / step));
  let totalSlots = perCol * actualCols;

  const totalOpenLower = tiers.tier2.length + tiers.tier3.length + tiers.tier4.length;
  let needFold = hasDone || totalOpenLower > totalSlots;
  let maxRowSlots = needFold ? Math.max(0, totalSlots - 1) : totalSlots;

  // When lower tiers cannot all fit, tier 3 gives way first (taking no slots ahead of tier 2).
  // If tier 2 alone still exceeds maxRowSlots, the focus card drops to fewer steps.
  if (tiers.tier2.length > maxRowSlots) {
    const tier2NeededLines = Math.ceil(tiers.tier2.length / actualCols);
    const needFoldForTier2 = hasDone || totalOpenLower > tiers.tier2.length || tiers.tier2.length > maxRowSlots;
    const neededLines = tier2NeededLines + (needFoldForTier2 ? 1 : 0);
    const neededLowerSpace = tierGapY + neededLines * step;
    const maxAvailableForHeroInRows = Math.max(100, room.height - neededLowerSpace);
    const { height: newHeroHeight, config: newHeroConfig } = fitHeroCard(focusArea.data, heroWidth, maxAvailableForHeroInRows, compactHero);
    if (newHeroHeight < currentHeroHeight) {
      currentHeroHeight = newHeroHeight;
      currentHeroNode = {
        ...currentHeroNode,
        height: currentHeroHeight,
        measured: { width: heroWidth, height: currentHeroHeight },
        data: { ...focusArea.data, ...newHeroConfig, tier: 1 },
      };
      startY = heroY + currentHeroHeight + tierGapY;
      availableHeight = Math.max(1, room.height - startY);
      perCol = Math.max(1, Math.floor((availableHeight + AREA_ROW.gap) / step));
      totalSlots = perCol * actualCols;
      needFold = hasDone || totalOpenLower > totalSlots;
      maxRowSlots = needFold ? Math.max(0, totalSlots - 1) : totalSlots;
    }
  }

  let rem = maxRowSlots;
  const shutTier2 = keepAnswersWithTheirArea(tiers.tier2, rem); rem = Math.max(0, rem - shutTier2.length); if (shutTier2.length < tiers.tier2.length) rem = 0; // a group that overflows keeps its spare slots from the plainer ones
  const shutTier3 = keepAnswersWithTheirArea(tiers.tier3, rem); rem = Math.max(0, rem - shutTier3.length); if (shutTier3.length < tiers.tier3.length) rem = 0; // a group that overflows keeps its spare slots from the plainer ones
  const shutTier4 = keepAnswersWithTheirArea(tiers.tier4, rem);

  const overflowWaiting = tiers.tier2.length - shutTier2.length;
  const overflowTier3 = tiers.tier3.length - shutTier3.length;
  const overflowTier4 = tiers.tier4.length - shutTier4.length;
  const overflowOtherOpen = overflowTier3 + overflowTier4;
  const overflowOpen = overflowWaiting + overflowOtherOpen;
  const overflowDone = hasDone ? tiers.tier5.length : 0;
  const hasFold = overflowOpen + overflowDone > 0;
  // The labels count Areas: an answer standing beside its Area is not one
  const waitingAreas = areasIn(tiers.tier2.slice(shutTier2.length));
  const { moreCount, doneCount, ...doneLabels } = foldedWork(tiers, shutTier3.length, shutTier4.length);
  const foldDisplayCount = waitingAreas + moreCount + doneCount || overflowOpen + overflowDone;

  const rowItems: { area: BoardArea; tier: 2 | 3 | 4 | 5 }[] = options.expanded
    ? [
        ...tiers.tier2.map((area) => ({ area, tier: 2 as const })),
        ...tiers.tier3.map((area) => ({ area, tier: 3 as const })),
        ...tiers.tier4.map((area) => ({ area, tier: 4 as const })),
        ...tiers.tier5.map((area) => ({ area, tier: 5 as const })),
      ]
    : [
        ...shutTier2.map((area) => ({ area, tier: 2 as const })),
        ...shutTier3.map((area) => ({ area, tier: 3 as const })),
        ...shutTier4.map((area) => ({ area, tier: 4 as const })),
      ];

  const nodes: OverviewNode[] = [currentHeroNode];
  rowItems.forEach(({ area, tier }, index) => {
    const c = index % actualCols;
    const r = Math.floor(index / actualCols);
    nodes.push({
      id: area.id,
      type: 'areaRow',
      position: { x: startX + c * (colWidth + AREA_ROW.gapX), y: startY + r * step },
      width: colWidth,
      height: AREA_ROW.height,
      measured: { width: colWidth, height: AREA_ROW.height },
      data: { ...area.data, tier },
      ...FIXED,
    });
  });

  if (hasFold) {
    const foldIndex = rowItems.length;
    const c = foldIndex % actualCols;
    const r = Math.floor(foldIndex / actualCols);
    nodes.push({
      id: OVERVIEW_FOLD,
      type: 'areaFold',
      position: { x: startX + c * (colWidth + AREA_ROW.gapX), y: startY + r * step },
      width: colWidth,
      height: AREA_ROW.height,
      measured: { width: colWidth, height: AREA_ROW.height },
      data: {
        ...doneLabels,
        count: foldDisplayCount,
        kind: waitingAreas + moreCount === 0 && doneCount > 0 ? 'done' : 'more',
        ...(waitingAreas > 0
          ? {
              waitingCount: waitingAreas,
              ...(moreCount > 0 ? { moreCount } : {}),
              ...(doneCount > 0 ? { doneCount } : {}),
            }
          : (moreCount > 0 && doneCount > 0 ? { moreCount, doneCount } : {})),
        expanded: options.expanded ?? false,
      },
      ...FIXED,
    });
  }

  return { form: 'rows', nodes, viewport: { x: 0, y: room.top, zoom: 1 } };
}

/** The nodes of the overview (`overviewPlan`). */
export function overviewLayout(areas: BoardArea[], size: Size, options: { expanded?: boolean } = {}): OverviewNode[] {
  return overviewPlan(areas, size, options).nodes;
}

/**
 * Connects cross-area links at Level 0, deduplicating multiple lines between the same areas.
 */
export function overviewEdges(areas: BoardArea[], nodes: OverviewNode[], links: BoardLink[]): Edge[] {
  if (!links.length || !areas.length || !nodes.length) return [];
  const ownerMap = new Map<string, string>();
  const titleMap = new Map<string, string>();
  for (const area of areas) {
    titleMap.set(area.id, area.data.title);
    for (const id of area.allMemberNodeIds) {
      ownerMap.set(id, area.id);
    }
  }

  // Only cards are linked by lines: one-line rows have none between them
  const rects = new Map<string, Rect>();
  const nodeTypeMap = new Map<string, string>();
  for (const n of nodes) {
    if (n.type === 'areaFold') continue;
    nodeTypeMap.set(n.id, n.type);
    rects.set(n.id, {
      x: n.position.x,
      y: n.position.y,
      width: n.width ?? (n.type === 'areaRow' ? AREA_ROW.minWidth : AREA_SIZE.width),
      height: n.height ?? (n.type === 'areaRow' ? AREA_ROW.height : AREA_SIZE.height),
    });
  }

  const resolve = nodeResolver(ownerMap.keys());
  const edges: Edge[] = [];
  const seenPairs = new Map<string, { count: number; edgeIndex: number; hasLabel: boolean }>();

  for (const link of links) {
    const from = resolve(link.from);
    const to = resolve(link.to);
    if (!from || !to) continue;
    const sourceArea = ownerMap.get(from);
    const targetArea = ownerMap.get(to);
    if (!sourceArea || !targetArea || sourceArea === targetArea) continue;

    const sourceRect = rects.get(sourceArea);
    const targetRect = rects.get(targetArea);
    if (!sourceRect || !targetRect) continue;

    // Only draw lines to/from full cards: no lines between two small cards or two rows
    const sourceType = nodeTypeMap.get(sourceArea);
    const targetType = nodeTypeMap.get(targetArea);
    if (sourceType !== 'area' && targetType !== 'area') continue;

    const pairKey = `${sourceArea}\n${targetArea}`;
    const existing = seenPairs.get(pairKey);
    const sourceTitle = titleMap.get(sourceArea) ?? sourceArea;
    const targetTitle = titleMap.get(targetArea) ?? targetArea;

    if (existing) {
      existing.count += 1;
      const targetEdge = edges[existing.edgeIndex]!;
      targetEdge.label = `${existing.count} links`;
      targetEdge.ariaLabel = `Link from ${sourceTitle} to ${targetTitle}: ${existing.count} links`;
      continue;
    }

    const [fromSide, toSide] = sidesBetween(sourceRect, targetRect);
    const edgeIndex = edges.length;
    seenPairs.set(pairKey, { count: 1, edgeIndex, hasLabel: Boolean(link.label) });
    edges.push({
      id: link.id,
      source: sourceArea,
      target: targetArea,
      sourceHandle: fromSide,
      targetHandle: toSide,
      ...(link.label ? { label: link.label } : {}),
      ariaLabel: `Link from ${sourceTitle} to ${targetTitle}${link.label ? `: ${link.label}` : ''}`,
      focusable: false,
      selectable: false,
      deletable: false,
      reconnectable: false,
    });
  }

  return edges;
}
