import type { PointerEvent as ReactPointerEvent } from 'react';
import { CHAT_LAYOUT, chatLayout } from '../../features/chat/chatLayout.js';

/** The line between the chat and the open part. It is dragged, or moved with the arrow keys. */
export function PaneDivider({ body, percent, maxPercent }: {
  /** The box that the two share. */
  body: HTMLElement | null;
  /** The chat's share of the width, and the most it can take. */
  percent: number;
  maxPercent: number;
}) {
  const drag = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || !body) return;
    const target = event.currentTarget;
    target.setPointerCapture(event.pointerId);
    const move = ({ clientX }: PointerEvent) => {
      const { left, width } = body.getBoundingClientRect();
      // The chat is the left pane: its share is what lies left of the pointer
      if (width > 0) chatLayout.setPercent(((clientX - left) / width) * 100);
    };
    const stop = ({ pointerId }: PointerEvent) => {
      if (target.hasPointerCapture(pointerId)) target.releasePointerCapture(pointerId);
      target.removeEventListener('pointermove', move);
      target.removeEventListener('pointerup', stop);
      target.removeEventListener('pointercancel', stop);
    };
    target.addEventListener('pointermove', move);
    target.addEventListener('pointerup', stop);
    target.addEventListener('pointercancel', stop);
  };
  return (
    <div role="separator" tabIndex={0} aria-orientation="vertical" aria-label="Resize the workspace panes"
      aria-valuemin={CHAT_LAYOUT.minPercent} aria-valuemax={maxPercent} aria-valuenow={Math.round(percent)}
      className="group z-10 -mx-0.5 flex w-1.5 shrink-0 cursor-col-resize items-center justify-center bg-border/60 hover:bg-primary/40 focus-visible:bg-primary/50 focus-visible:outline-hidden"
      title="Drag, or use the arrow keys, to resize the panes"
      onPointerDown={drag}
      onKeyDown={(event) => {
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
        event.preventDefault();
        chatLayout.setPercent(percent + (event.key === 'ArrowRight' ? 3 : -3));
      }} />
  );
}
