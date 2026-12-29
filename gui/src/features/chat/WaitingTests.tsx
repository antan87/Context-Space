import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { TestTurnHolder, WaitingTestRun } from '../../../../src/shared/test-turn.js';
import { Button } from '../../design/index.js';
import { apiFetch } from '../../lib/api/client.js';
import { useClockTick } from '../../lib/useClockTick.js';

const POLL_MS = 5_000;

const minutesSince = (since: string, now: number) => Math.floor((now - Date.parse(since)) / 60_000);

function waitingFor(holder: TestTurnHolder | null, now: number): string {
  if (!holder) return 'Another workspace is running its tests.';
  const minutes = minutesSince(holder.since, now);
  return `${holder.workspace} is running its tests${minutes > 0 ? `, ${minutes} min so far` : ''}.`;
}

/** Above the message box while full test runs of this workspace wait for another's: why nothing happens, and a way past it for each. */
export function WaitingTests({ workspaceId, watching }: { workspaceId: string; watching: boolean }) {
  return watching ? <WaitingRuns workspaceId={workspaceId} /> : null;
}

function WaitingRuns({ workspaceId }: { workspaceId: string }) {
  const client = useQueryClient();
  const now = useClockTick();
  const base = `/api/workspace/${encodeURIComponent(workspaceId)}/test-turn`;
  const key = ['test-turn', workspaceId];
  const { data } = useQuery({
    queryKey: key,
    queryFn: () => apiFetch<{ waiting: WaitingTestRun[]; holder: TestTurnHolder | null }>(base),
    // What waited during an earlier answer says nothing about this one.
    gcTime: 0,
    // Mounted only while an AI turn is running; CLI test locks live out-of-process,
    // so keep the 5 s poll while watching (EventBus still pushes immediate "Run now" clicks).
    refetchInterval: POLL_MS,
    retry: false,
  });
  const start = useMutation({
    mutationFn: (id: string) => apiFetch(`${base}/${id}/run-now`, { method: 'POST' }),
    onSettled: () => client.invalidateQueries({ queryKey: key }),
  });
  if (!data?.waiting.length) return null;
  return (
    <div data-waiting-tests="" className="mb-1.5 rounded-card border border-border bg-card px-2.5 py-1.5 text-xs">
      <div role="status">
        <p className="font-medium">Tests wait for their turn</p>
        <p className="break-words text-muted-foreground">{waitingFor(data.holder, now)} {data.waiting.length > 1 ? 'These start one by one after it.' : 'These start by themselves after it.'}</p>
      </div>
      <ul>
        {data.waiting.map((run) => {
          const name = run.repos.join(', ');
          const minutes = minutesSince(run.since, now);
          return (
            <li key={run.id} className="mt-1 flex items-center justify-between gap-2">
              <span className="min-w-0 break-words">{name}{minutes > 0 && <span className="text-muted-foreground">, waits {minutes} min</span>}</span>
              <Button type="button" size="sm" variant="outline" aria-label={`Run now: ${name}`} disabled={start.isPending} onClick={() => start.mutate(run.id)}>Run now</Button>
            </li>
          );
        })}
      </ul>
      {start.isError && <p role="alert" className="text-destructive">Couldn't start them. Try again.</p>}
    </div>
  );
}
