import { readingPlace } from './chatMemory.js';
import { startTransition, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';

/** What a chat opens with: more than a screen, also when every message is one line. */
const FIRST_DRAWN = 30;
/** How many earlier ones follow at a time: few enough that a key press, a scroll or a switch to another workspace never waits for them. */
const NEXT_DRAWN = 25;

/** When the page has nothing else to do, and otherwise within half a second. Safari cannot tell. */
function whenIdle(run: () => void): () => void {
  if (!window.requestIdleCallback) {
    const timer = setTimeout(run, 50);
    return () => clearTimeout(timer);
  }
  const request = window.requestIdleCallback(run, { timeout: 500 });
  return () => window.cancelIdleCallback(request);
}

/**
 * Lets a long chat open at its newest messages at once. Answers from which item to draw; the ones before it follow by
 * themselves in small steps, without moving what the person reads.
 */
export function useNewestFirst(list: RefObject<HTMLElement | null>, chat: string | null, items: number, active: boolean): number {
  const newest = Math.max(0, items - FIRST_DRAWN);
  const [drawn, setDrawn] = useState(() => ({ chat, from: readingPlace(chat ?? undefined)?.from ?? newest }));
  if (drawn.chat !== chat) setDrawn({ chat, from: newest });
  // A chat that lost messages must still show its end.
  const from = Math.min(drawn.from, newest);

  useEffect(() => {
    if (!active || from === 0) return;
    // After the browser has shown what is there. As a transition, so that anything the person does goes first.
    return whenIdle(() => startTransition(() => {
      setDrawn((now) => (now.chat === chat ? { chat, from: Math.max(0, from - NEXT_DRAWN) } : now));
    }));
  }, [active, chat, from]);

  const before = useRef<{ chat: string | null; from: number; first: Element | null }>({ chat, from, first: null });
  useLayoutEffect(() => {
    const box = list.current;
    const first = box?.lastElementChild?.firstElementChild ?? null;
    const last = before.current;
    before.current = { chat, from, first };
    if (!box || !first || !last.first?.isConnected || last.chat !== chat || from >= last.from) return;
    // Chromium and Firefox keep the place themselves when something is added above it, except at the very top.
    if (box.scrollTop > 0 && CSS.supports('overflow-anchor', 'auto')) return;
    box.scrollBy({ top: last.first.getBoundingClientRect().top - first.getBoundingClientRect().top, behavior: 'instant' });
  });
  return from;
}
