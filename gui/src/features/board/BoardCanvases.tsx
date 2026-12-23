/**
 * The two canvases of the Board: the overview of all Areas, and the cards inside one. Neither lets a person drag, connect or
 * zoom; they only show, and the Board decides what moves the view.
 */

import { useRef } from 'react';
import { Background, BackgroundVariant, ConnectionMode, MarkerType, ReactFlow, type DefaultEdgeOptions, type Edge, type NodeTypes, type ReactFlowInstance } from '@xyflow/react';
import type { OverviewNode } from './areas/types.js';
import type { BoardNode } from './boardLayout.js';
import { BoardAnswerCard } from './cards/AnswerCard.js';
import { BoardArea, BoardAreaFold, BoardAreaMini, BoardAreaRow } from './cards/AreaCards.js';
import { BoardCheckpoint, BoardLane } from './cards/CheckpointCards.js';
import { BoardCommit, BoardPlaceholder, BoardUncommitted } from './cards/CommitCards.js';
import { BoardDocument } from './cards/DocumentCard.js';
import { BoardFile } from './cards/FileCard.js';
import { BoardFoldRow, BoardMoreTile, BoardPager } from './rows/RowControls.js';
import { BoardNote } from './cards/NoteCard.js';
import { BoardRowHead } from './rows/RowHead.js';
import { hasDragSelection } from './cards/cardParts.js';
import { areaView, READABLE_ZOOM } from './boardRows.js';
import { navigate } from './canvasView.js';

const OVERVIEW_NODE_TYPES: NodeTypes = { area: BoardArea, areaRow: BoardAreaRow, areaMini: BoardAreaMini, areaFold: BoardAreaFold, checkpoint: BoardCheckpoint };
const AREA_NODE_TYPES: NodeTypes = {
  lane: BoardLane,
  checkpoint: BoardCheckpoint,
  document: BoardDocument,
  commit: BoardCommit,
  placeholder: BoardPlaceholder,
  uncommitted: BoardUncommitted,
  note: BoardNote,
  file: BoardFile,
  answer: BoardAnswerCard,
  step: BoardRowHead,
  fold: BoardFoldRow,
  more: BoardMoreTile,
  pager: BoardPager,
};

/** Lines point from the thing that was linked to the thing it was linked to. */
const EDGE_OPTIONS: DefaultEdgeOptions = { markerEnd: { type: MarkerType.ArrowClosed, color: 'var(--muted-foreground)', width: 14, height: 14 } };

/** Nothing on a canvas is dragged, connected, selected or deleted, and no key or wheel zooms it. */
const SHOWS_ONLY = {
  proOptions: { hideAttribution: true },
  tabIndex: 0,
  defaultEdgeOptions: EDGE_OPTIONS,
  connectionMode: ConnectionMode.Loose,
  nodesDraggable: false,
  nodesConnectable: false,
  nodesFocusable: false,
  edgesFocusable: false,
  elementsSelectable: false,
  deleteKeyCode: null,
  panActivationKeyCode: null,
  selectionKeyCode: null,
  multiSelectionKeyCode: null,
  zoomActivationKeyCode: null,
  disableKeyboardA11y: true,
  zoomOnScroll: false,
  zoomOnPinch: false,
  zoomOnDoubleClick: false,
  minZoom: READABLE_ZOOM,
  attributionPosition: 'bottom-center',
} as const;

interface OverviewCanvasProps {
  nodes: OverviewNode[];
  edges: Edge[];
  viewport: { x: number; y: number; zoom: number } | undefined;
  /** The finished Areas are unfolded, so the wheel moves the view. */
  scrolls: boolean;
  onInit: (instance: ReactFlowInstance<OverviewNode>) => void;
  /** A press beside the cards. */
  onClear: () => void;
  /** A person moved the view by keyboard. */
  onMoved: () => void;
  /** Zero was pressed: the Board goes back to where it fits. */
  onFit: () => void;
}

export function OverviewCanvas({ nodes, edges, viewport, scrolls, onInit, onClear, onMoved, onFit }: OverviewCanvasProps) {
  const flow = useRef<ReactFlowInstance<OverviewNode> | null>(null);
  return (
    <ReactFlow
      {...SHOWS_ONLY}
      id="board-overview-flow"
      className="board-flow"
      aria-label="Board overview canvas. Arrow keys pan, zero puts the board back in view. Press a card to open it."
      nodes={nodes}
      edges={edges}
      nodeTypes={OVERVIEW_NODE_TYPES}
      defaultViewport={viewport}
      onInit={(instance) => {
        flow.current = instance;
        onInit(instance);
      }}
      onPaneClick={onClear}
      onKeyDown={(event) => navigate(flow.current, event, onMoved, onFit)}
      panOnScroll={scrolls}
      maxZoom={1}
    >
      <Background variant={BackgroundVariant.Dots} gap={20} size={1.5} />
    </ReactFlow>
  );
}

interface AreaCanvasProps {
  nodes: BoardNode[];
  edges: Edge[];
  onInit: (instance: ReactFlowInstance<BoardNode>) => void;
  /** The card the pointer is on, or none. */
  onPoint: (id: string | null) => void;
  /** The card that was pressed, or none when the press went beside them. */
  onSelect: (id: string | null) => void;
}

export function AreaCanvas({ nodes, edges, onInit, onPoint, onSelect }: AreaCanvasProps) {
  return (
    <ReactFlow
      {...SHOWS_ONLY}
      id="board-area-flow"
      className="board-flow board-flow-rows"
      aria-label="Board card. Press a step, a folded row or a plus button to open that row."
      nodes={nodes}
      edges={edges}
      onNodeMouseEnter={(_event, node) => onPoint(node.id)}
      onNodeMouseLeave={() => onPoint(null)}
      nodeTypes={AREA_NODE_TYPES}
      defaultViewport={areaView()}
      panOnDrag={false}
      panOnScroll={false}
      preventScrolling={false}
      onInit={onInit}
      onPaneClick={() => onSelect(null)}
      onNodeClick={(event, node) => {
        const target = event.target as HTMLElement | null;
        if (target?.closest('button, a, input, textarea, select')) return;
        const nodeEl = target?.closest('.react-flow__node') ?? event.currentTarget;
        if (hasDragSelection(nodeEl, event)) return;
        if (!['fold', 'more', 'pager'].includes(node.type ?? '')) onSelect(node.id);
      }}
      maxZoom={READABLE_ZOOM}
    >
      <Background variant={BackgroundVariant.Dots} gap={20} size={1.5} />
    </ReactFlow>
  );
}
