import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { ApiError, apiFetch } from '../../lib/api/client.js';
import { registerLiveFeedReaction } from '../progress/liveFeedHub.js';
import { progressFactsKey } from '../progress/progressRequests.js';
import { planFileKey } from '../plan/planFile.js';
import { newsKey } from '../plan/whatsNew.js';
import type { BoardArea } from './areas/types.js';
import { boardKey } from './boardData.js';

export interface FinishedBoardItem {
  key: string;
  kind: 'checkpoint' | 'step' | 'decision';
  text: string;
  by: string;
  at: string;
}

interface HistorySummary {
  kind: string;
  by: string;
  at: string;
  summary: string;
  revision?: number;
}

interface UndoPosition { seq: number; dbId: string }

export interface DatabaseHistoryEntry extends HistorySummary, UndoPosition {
  revision: number;
  reversible: boolean;
  undoneBy: number | null;
}

export type BoardHistory = { finished: FinishedBoardItem[] } & (
  | { store: 'database'; dbId: string; revision: number; entries: DatabaseHistoryEntry[] }
  | { store: 'file'; entries: Array<HistorySummary & { reversible: false }> }
);

export function finishedAreaOf(areas: Array<Pick<BoardArea, 'id' | 'checkpointKey' | 'planItems'>>, item: FinishedBoardItem): string | undefined {
  return areas.find((area) => {
    if (item.kind === 'checkpoint') return area.checkpointKey === item.key;
    if (item.kind === 'step') return area.planItems?.steps.some((step) => step.key === item.key);
    return area.planItems?.decisions.some((decision) => decision.key === item.key);
  })?.id;
}

export const boardHistoryKey = (workspace: string) => ['board-history', workspace] as const;
const historyUrl = (workspace: string) => `/api/workspace/${encodeURIComponent(workspace)}/board/history`;

function refreshBoardHistory(workspace: string, queryClient: QueryClient): void {
  const queryKey = boardHistoryKey(workspace);
  const state = queryClient.getQueryState(queryKey);
  if (state?.fetchStatus === 'fetching' && state.data === undefined) {
    // Invalidation alone reuses a cold fetch, even if its snapshot predates this event.
    void queryClient.cancelQueries({ queryKey }).then(() => queryClient.invalidateQueries({ queryKey }));
  } else {
    void queryClient.invalidateQueries({ queryKey });
  }
}

registerLiveFeedReaction({
  isDatabase: (workspace, queryClient) => queryClient.getQueryData<BoardHistory>(boardHistoryKey(workspace))?.store === 'database',
  onBoard: refreshBoardHistory,
  onPlan: refreshBoardHistory,
  onDatabaseReconnect: refreshBoardHistory,
});

export function useBoardHistory(workspace: string, { enabled }: { enabled: boolean }) {
  return useQuery({
    queryKey: boardHistoryKey(workspace),
    queryFn: ({ signal }) => apiFetch<BoardHistory>(historyUrl(workspace), { signal }),
    enabled,
  });
}

export function useUndoBoardChange(workspace: string) {
  const queryClient = useQueryClient();
  const currentKeys = [boardHistoryKey(workspace), boardKey(workspace), planFileKey(workspace)];
  const refresh = (keys: ReadonlyArray<readonly unknown[]>) => {
    for (const queryKey of keys) void queryClient.invalidateQueries({ queryKey });
  };
  return useMutation({
    mutationFn: ({ seq, dbId }: DatabaseHistoryEntry) => apiFetch<{ ok: true; seq: number; undid: number; summary: string }>(
      `${historyUrl(workspace)}/undo`, { method: 'POST', body: JSON.stringify({ seq, dbId }) },
    ),
    onSuccess: () => refresh([
      ...currentKeys, newsKey(workspace), ['workspace-work', workspace], ['workspace-lifecycle', workspace],
      ['needs-you'], progressFactsKey(workspace),
    ]),
    onError: (error) => {
      if (error instanceof ApiError && error.status === 409) refresh(currentKeys);
    },
  });
}
