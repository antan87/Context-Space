import { useEffect, useRef } from 'react';
import { useLocation } from 'react-router-dom';
import { isActiveReviewEntry, readReviewMarker, retireReviewIfWorkspaceChanged, retireReviewToken } from '../features/changes/reviewHistory.js';
import { closeCodeWindow } from '../features/workspace-shell/openRequests.js';

/** Closes Review when its workspace is left. All work only covers it, so Back from there finds it open. */
export function useReviewExit(currentWorkspace: string | null, onAllWorkRoute: boolean) {
  const location = useLocation();
  const coveredReview = useRef<ReturnType<typeof readReviewMarker>>(null);
  useEffect(() => {
    if (onAllWorkRoute) {
      const marker = readReviewMarker(location.state);
      coveredReview.current = marker && isActiveReviewEntry(location.state, marker.workspace) ? marker : null;
      return;
    }
    const previousReview = coveredReview.current;
    coveredReview.current = null;
    const leftWorkspace = retireReviewIfWorkspaceChanged(currentWorkspace);
    if (leftWorkspace) closeCodeWindow(leftWorkspace, null);
    // Review's slot is unmounted on All work. Keep its entry for Back and retire it on a workspace exit.
    if (previousReview && previousReview.workspace !== currentWorkspace) {
      retireReviewToken(previousReview.token);
      if (previousReview.workspace !== leftWorkspace) closeCodeWindow(previousReview.workspace, null);
    }
  }, [currentWorkspace, location.state, onAllWorkRoute]);
}
