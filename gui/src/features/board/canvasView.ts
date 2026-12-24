/**
 * Moving the view of the Board's canvases: by keyboard, to what has the focus, and to a card. Also how a card is found on them.
 */

import type { FocusEvent, KeyboardEvent } from 'react';
import type { ReactFlowInstance } from '@xyflow/react';
import { OVERVIEW_INSET } from './overview/sizes.js';
import type { OverviewNode } from './areas/types.js';
import type { BoardNode } from './boardLayout.js';
import { REVEAL_MARGIN, revealViewport } from './boardReveal.js';

const PAN_STEP = 96;
/** A node of the Board: one on a canvas, or a card on the page of an Area's story (`AreaStory`), which carries the same id. */
export const BOARD_NODE = '.react-flow__node, [data-board-node]';
export const nodeById = (id: string) => {
  const quoted = id.replace(/["\\]/g, '\\$&');
  return `.react-flow__node[data-id="${quoted}"], [data-board-node][data-id="${quoted}"], [data-board-node][data-story-aliases~="${encodeURIComponent(id)}"]`;
};
/** How long a move of the view takes, in ms: none for those who ask for less motion. */
export const moveMs = (ms: number) => (window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : ms);
type BoardFlowInstance = ReactFlowInstance<OverviewNode> | ReactFlowInstance<BoardNode>;

/**
 * Arrow keys pan and zero puts the board back where it fits: the canvas is a keyboard stop of its own. Nothing zooms.
 */
export function navigate(flow: BoardFlowInstance | null, event: KeyboardEvent<HTMLDivElement>, onMoved: () => void, onFit: () => void) {
  const onNode = event.target instanceof HTMLElement && event.target.classList.contains('react-flow__node');
  if (!flow || (event.target !== event.currentTarget && !onNode) || event.altKey || event.ctrlKey || event.metaKey) return;
  const { x, y, zoom } = flow.getViewport();
  const pan = (dx: number, dy: number) => void flow.setViewport({ x: x + dx, y: y + dy, zoom }, { duration: moveMs(120) });
  switch (event.key) {
    case 'ArrowLeft': pan(PAN_STEP, 0); break;
    case 'ArrowRight': pan(-PAN_STEP, 0); break;
    case 'ArrowUp': pan(0, PAN_STEP); break;
    case 'ArrowDown': pan(0, -PAN_STEP); break;
    case '0': onFit(); event.preventDefault(); return;
    default: return;
  }
  onMoved();
  event.preventDefault();
}

/**
 * Whether a press went to the canvas itself.
 */
export function isViewGesture(container: HTMLElement | null, target: EventTarget): boolean {
  if (!(target instanceof Element) || !container?.contains(target)) return false;
  if (target.closest('.react-flow__node button, .react-flow__node a, .react-flow__node [role="button"]')) return false;
  return Boolean(target.closest('.react-flow__pane'));
}

/**
 * A node that gets the keyboard's focus while out of view is brought into view.
 */
export function showFocused(flow: BoardFlowInstance | null, event: FocusEvent<HTMLDivElement>, size: { width: number; height: number }, onMoved: () => void) {
  const target = event.target as HTMLElement;
  const id = target.closest<HTMLElement>('.react-flow__node')?.dataset.id;
  const node = id ? flow?.getInternalNode(id) : undefined;
  if (!flow || !node) return;
  const { x, y, zoom } = flow.getViewport();
  const { x: left, y: top } = node.internals.positionAbsolute;
  const width = node.measured.width ?? node.width ?? 0;
  const height = node.measured.height ?? node.height ?? 0;
  const next = revealViewport({ x, y, zoom }, { x: left, y: top, width, height }, size, REVEAL_MARGIN, OVERVIEW_INSET.top);
  if (!next) return;
  onMoved();
  void flow.setViewport(next, { duration: moveMs(200) });
}

/** Brings an overview node whole into view, moving the least needed, and not at all when it already is. */
export function revealOverviewNode(flow: ReactFlowInstance<OverviewNode> | null, node: { position: { x: number; y: number }; width?: number | null; height?: number | null }, size: { width: number; height: number }, onMoved: () => void, from?: { x: number; y: number; zoom: number }) {
  if (!flow) return;
  const next = revealViewport(from ?? flow.getViewport(), { x: node.position.x, y: node.position.y, width: node.width ?? 260, height: node.height ?? 160 }, size, REVEAL_MARGIN, OVERVIEW_INSET.top);
  if (!next) return;
  // The view is the person's now (as after a pan): a layout that changes later does not take it back
  onMoved();
  void flow.setViewport(next, { duration: moveMs(300) });
}

/** Where an Area grows from when it opens: the middle of the control or card it was opened with, as a transform-origin on the stage. */
export function growsFrom(stage: HTMLElement | null, from: Element | null | undefined, otherwise: string): string {
  const box = stage?.getBoundingClientRect();
  if (!from || !box || box.width === 0 || box.height === 0) return otherwise;
  const at = from.getBoundingClientRect();
  const x = Math.round(((at.left + at.width / 2 - box.left) / box.width) * 100);
  const y = Math.round(((at.top + at.height / 2 - box.top) / box.height) * 100);
  return `${x}% ${y}%`;
}
