import { useCallback, useEffect, useLayoutEffect, useRef, type RefObject, type SyntheticEvent, type UIEvent } from 'react';
import type { ConversationSnapshot } from '../../../../../src/agent/conversation-types.js';

/** This close to the end still counts as reading the newest line. */
const NEAR_END = 48;

/** Keeps the newest line in view while the person reads it, and leaves the list alone once they scroll up. */
export function useFollowNewest(list: RefObject<HTMLElement | null>, snapshot: ConversationSnapshot | null, active: boolean, selecting: boolean) {
  const following = useRef(true);
  const lastTop = useRef(0);
  const showNewest = useCallback((box: HTMLElement) => {
    box.scrollTop = box.scrollHeight;
    lastTop.current = box.scrollTop;
  }, []);

  // Another chat opens at its newest line.
  const id = snapshot?.id;
  useLayoutEffect(() => { following.current = true; }, [id]);

  useLayoutEffect(() => {
    if (active && list.current && following.current) showNewest(list.current);
  }, [list, active, snapshot, showNewest]);

  // The list shrinks when the message box grows (a queued message, its editor, Send now's question): keep the
  // newest line in view if it was. Content that grows inside the list, like an opened run of work, does not move it.
  useEffect(() => {
    const box = list.current;
    if (!active || selecting || !box || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      if (following.current) showNewest(box);
    });
    observer.observe(box);
    return () => observer.disconnect();
  }, [list, active, selecting, showNewest]);

  return {
    /** The person did something that belongs at the end, like sending a message. */
    follow: useCallback(() => { following.current = true; }, []),
    onScroll: (event: UIEvent<HTMLElement>) => {
      const box = event.currentTarget;
      // Only scrolling up stops following: a picture that grew before this event ran also leaves the end further away.
      if (box.scrollHeight - box.clientHeight - box.scrollTop < NEAR_END) following.current = true;
      else if (box.scrollTop < lastTop.current) following.current = false;
      lastTop.current = box.scrollTop;
    },
    // A picture gets its height only once it has loaded, after the newest line was scrolled to.
    onLoadCapture: (event: SyntheticEvent<HTMLElement>) => {
      if (following.current) showNewest(event.currentTarget);
    },
  };
}
