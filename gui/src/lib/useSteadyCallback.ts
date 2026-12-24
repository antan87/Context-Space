import { useCallback, useLayoutEffect, useRef } from 'react';

/**
 * A function that stays the same while it does what the latest render says. For what many memoized parts receive, so that
 * a new version of it does not redraw them all. Call it from events, not while drawing.
 */
export function useSteadyCallback<Args extends unknown[], Result>(callback: (...args: Args) => Result): (...args: Args) => Result {
  const latest = useRef(callback);
  useLayoutEffect(() => { latest.current = callback; });
  return useCallback((...args: Args) => latest.current(...args), []);
}
