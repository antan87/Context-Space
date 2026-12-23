/**
 * What a card inside an open Area can do. The overview has its own set, in `BoardSection.tsx`.
 */

import { useCallback, useMemo } from 'react';
import type { BoardActions } from './boardActions.js';
import type { useBoardNotes } from './useBoardNotes.js';
import type { usePlanChanges } from './usePlanChanges.js';

type FromTheBoard = Pick<BoardActions,
  | 'workspaceId' | 'workspacePath' | 'readOnly' | 'activeAreaTitle'
  | 'openInReader' | 'openCode' | 'openArtifacts'
  | 'toggleRow' | 'setRowPage' | 'setRowTab' | 'selectThread' | 'askInCLI'>;

interface AreaActionsOptions extends FromTheBoard {
  /** The Area is drawn as a page to read, not as a canvas. */
  isStory: boolean;
  planChanges: ReturnType<typeof usePlanChanges>;
  noteActions: ReturnType<typeof useBoardNotes>['noteActions'];
}

const nothing = () => {};

export function useAreaActions({
  workspaceId, workspacePath, readOnly, activeAreaTitle, isStory,
  openInReader, openCode, openArtifacts, toggleRow, setRowPage, setRowTab, selectThread, askInCLI,
  planChanges, noteActions,
}: AreaActionsOptions): BoardActions {
  // Keep the question in view until its answer saves, so a failed save leaves its controls and error in place.
  const { answerDecision } = planChanges;
  const answerInStory = useCallback<typeof answerDecision>(
    (key, answer, expected, options) => answerDecision(key, answer, expected, { ...options, optimistic: false }),
    [answerDecision],
  );
  return useMemo(() => ({
    workspaceId,
    workspacePath,
    readOnly,
    activeAreaTitle,
    openInReader,
    openCode,
    toggleGroup: nothing,
    keepFocus: nothing,
    toggleRow,
    openArtifacts,
    setRowPage,
    setRowTab,
    selectThread,
    ...planChanges,
    ...(isStory ? { answerDecision: answerInStory } : {}),
    ...noteActions,
    askInCLI,
  }), [workspaceId, workspacePath, readOnly, activeAreaTitle, isStory, openInReader, openCode, openArtifacts, toggleRow, setRowPage, setRowTab, selectThread, askInCLI, planChanges, answerInStory, noteActions]);
}
