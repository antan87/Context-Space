import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CircleCheck } from 'lucide-react';
import { useEffect, useMemo, useRef } from 'react';
import { requestArchive } from '../../lib/places/archiveRequest.js';
import { Button } from '../../design/index.js';
import { apiFetch } from '../../lib/api/client.js';
import { fetchNeedsYou, needsYouKey, type WorkspaceNeeds } from '../../lib/requests/needsYou.js';
import { useChatAttention } from './useChatAttention.js';

/** What an AI said when it reached the goal of the workspace, until the person goes on. */
export function GoalReachedCard({ workspaceId, active, busy, saidAt, onNotDone }: {
  workspaceId: string;
  /** The chat is on screen. */
  active: boolean;
  /** An agent works here now. */
  busy: boolean;
  /** When the person last wrote here (ms). */
  saidAt: number;
  onNotDone: () => void;
}) {
  const { open } = useChatAttention();
  const asked = useMemo(() => open.map((request) => request.id).sort().join(','), [open]);
  const goal = useQuery({
    queryKey: needsYouKey([workspaceId], asked),
    queryFn: ({ signal }) => fetchNeedsYou([workspaceId], signal),
    enabled: active && Boolean(workspaceId),
    refetchInterval: 30_000,
    staleTime: 0,
    placeholderData: keepPreviousData,
  }).data?.workspaces[0]?.goal;
  const queryClient = useQueryClient();
  // An agent reports in its last step, so the card and the menu are read again as its turn ends, not at the next poll.
  const wasBusy = useRef(busy);
  useEffect(() => {
    if (wasBusy.current && !busy) void queryClient.invalidateQueries({ queryKey: ['needs-you'] });
    wasBusy.current = busy;
  }, [busy, queryClient]);
  const takeBack = useMutation({
    mutationFn: () => apiFetch(`/api/workspace/${encodeURIComponent(workspaceId)}/goal-reached`, { method: 'DELETE' }),
    onSuccess: () => {
      queryClient.setQueriesData<{ workspaces: WorkspaceNeeds[] }>({ queryKey: ['needs-you'] }, (known) => known && {
        workspaces: known.workspaces.map((needs) => needs.workspaceId === workspaceId ? { ...needs, goal: undefined } : needs),
      });
      onNotDone();
    },
  });
  if (!goal || Date.parse(goal.at) < saidAt) return null;
  return <section aria-label="Goal reached" className="space-y-1 rounded-lg border border-[var(--state-done)] px-4 py-3 text-sm">
    <h3 className="flex items-center gap-2 font-semibold text-[var(--state-done)]"><CircleCheck size={16} aria-hidden="true" /> Goal reached</h3>
    <p className="wrap-anywhere">{goal.summary}</p>
    {goal.caveats && <p className="wrap-anywhere text-xs text-muted-foreground">{goal.caveats}</p>}
    <div className="flex flex-wrap items-center gap-2 pt-1">
      <Button type="button" size="sm" onClick={() => requestArchive(workspaceId)}>Archive</Button>
      <Button type="button" size="sm" variant="outline" disabled={takeBack.isPending} onClick={() => takeBack.mutate()}>Not done yet</Button>
      {takeBack.isError && <p role="alert" className="text-xs text-destructive">Could not save that. Try again.</p>}
    </div>
  </section>;
}
