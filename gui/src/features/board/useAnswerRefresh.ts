/**
 * The Refresh button of an answer that is out of date, and the keyboard when that button goes.
 */

import { useCallback, useLayoutEffect, useRef } from 'react';
import type { BoardArea } from './areas/types.js';
import { refreshRequest } from './questionsArea.js';

export function useAnswerRefresh(activeArea: BoardArea | undefined, active: boolean) {
  const refreshButtonRef = useRef<HTMLButtonElement>(null);
  const answerTitleRef = useRef<HTMLHeadingElement>(null);
  const restoreAnswerTitle = useRef(false);
  const refreshText = activeArea?.answer ? refreshRequest(activeArea.answer) : null;
  // Refresh had the keyboard: when the answer is fresh again (and Refresh is gone), the keyboard goes to the answer's title
  const keepAnswerTitle = useCallback(() => { restoreAnswerTitle.current = true; }, []);
  const leaveAnswerTitle = useCallback((moving: boolean) => { if (moving) restoreAnswerTitle.current = false; }, []);
  useLayoutEffect(() => {
    if (!refreshText && restoreAnswerTitle.current && active) answerTitleRef.current?.focus({ preventScroll: true });
    if (!refreshText) restoreAnswerTitle.current = false;
  }, [refreshText, active, activeArea?.id]);

  return { refreshText, refreshButtonRef, answerTitleRef, keepAnswerTitle, leaveAnswerTitle };
}
