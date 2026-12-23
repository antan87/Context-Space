/**
 * Which Area is open. An Area that closes stays drawn until its animation has ended.
 */

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { SteppedState } from './boardState.js';

/** How long the closing animation takes (`.board-area-exit` in board.css), and a little. */
const CLOSING_MS = 210;

export function useSteppedArea() {
  const [stepped, setStepped] = useState<SteppedState>(null);
  /** The Area that is open now, for what runs later (a press, an answer that arrives). */
  const steppedRef = useRef<SteppedState>(null);
  useLayoutEffect(() => { steppedRef.current = stepped; }, [stepped]);

  const closing = useRef<ReturnType<typeof setTimeout> | null>(null);
  const keepOpen = useCallback(() => {
    if (closing.current) clearTimeout(closing.current);
    closing.current = null;
  }, []);
  useEffect(() => keepOpen, [keepOpen]);

  /** Opens an Area, growing from `origin`. The one that is open already stays as it is. */
  const openArea = useCallback((areaId: string, origin: string) => {
    keepOpen();
    setStepped((curr) => (curr?.areaId === areaId && curr.phase === 'open' ? curr : { areaId, origin, phase: 'open' }));
  }, [keepOpen]);

  const closeArea = useCallback(() => {
    keepOpen();
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setStepped(null);
      return;
    }
    setStepped((curr) => (curr ? { ...curr, phase: 'closing' } : null));
    closing.current = setTimeout(() => {
      closing.current = null;
      setStepped(null);
    }, CLOSING_MS);
  }, [keepOpen]);

  return { stepped, setStepped, steppedRef, openArea, closeArea };
}
