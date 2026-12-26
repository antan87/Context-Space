import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { apiFetch } from '../../lib/api/client.js';
import { markWorkspaceData } from '../../lib/api/workspaceDataMark.js';
import type { AISession, Feature } from '../../types.js';
import { savedSessionsKey } from './savedSessionsKey.js';
import { SessionHistory } from './SessionHistory.js';
import { TranscriptDialog } from './TranscriptDialog.js';

const NONE: AISession[] = [];

/** Every saved session of a workspace. Read again on each visit; the last list stays on screen meanwhile. */
function useSavedSessions(workspace: string) {
  return useQuery({
    queryKey: savedSessionsKey(workspace),
    queryFn: async ({ signal }) => {
      const { sessions } = await apiFetch<{ sessions?: AISession[] }>(`/api/workspace/${encodeURIComponent(workspace)}/sessions`, { signal });
      markWorkspaceData(workspace, 'sessions', signal);
      return sessions ?? NONE;
    },
    gcTime: 60 * 60_000,
    refetchOnWindowFocus: false,
    retry: false,
  });
}

interface SavedSessionsProps {
  ws: Feature;
  showToast?: (message: string, type?: 'success' | 'error' | 'info', duration?: number) => void;
}

/** The Sessions section of a workspace: its recorded AI sessions, read only while this is on screen. */
export function SavedSessions({ ws, showToast }: SavedSessionsProps) {
  const { data = NONE, isFetching } = useSavedSessions(ws.branchName);
  const [opened, setOpened] = useState<AISession | null>(null);
  return (
    <section aria-labelledby="session-history-heading" className="space-y-4">
      <div className="rounded-xl border border-border bg-card p-4 shadow-xs">
        <h2 id="session-history-heading" className="text-sm font-semibold text-foreground">
          AI Sessions & History
        </h2>
        <p className="text-xs text-muted-foreground mt-0.5">
          Inspect recorded session logs, turns, and token usage.
        </p>
      </div>
      <SessionHistory ws={ws} showToast={showToast} onOpenTranscript={setOpened} sessions={data} sessionsLoading={isFetching} />
      {opened && <TranscriptDialog activeSession={opened} ws={ws} onClose={() => setOpened(null)} showToast={(...toast) => showToast?.(...toast)} />}
    </section>
  );
}
