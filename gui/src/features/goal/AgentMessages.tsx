import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { useEventBusConnected } from '../../lib/api/useAppEventBus.js';
import type { WorkspaceAgentMessage, WorkspaceAgentMessagesResponse } from '../../../../src/shared/goal.js';
import { Button } from '../../design/index.js';
import { chatPath } from '../../lib/places/chatRoute.js';
import { floatingChatStore } from '../../lib/places/floatingChatStore.js';
import { conversationPath } from '../chat/useConversationView.js';
import { whenText } from '../plan/planView.js';
import { dashboardSessionFetch } from '../../lib/requests/terminals.js';

const PREVIEW = 240;
const LATEST = 4;

function Message({ workspace, item }: { workspace: string; item: WorkspaceAgentMessage }) {
  const [expanded, setExpanded] = useState(false);
  const long = item.text.length > PREVIEW;
  const at = item.at === null ? undefined : new Date(item.at).toISOString();
  return (
    <li className="space-y-1 py-3">
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <span className="font-medium">{item.from} {item.to && <>to {item.to}</>}</span>
        {item.kind === 'handover' && <span className="text-xs text-primary">Handover{item.limitLabel && ` · ${item.limitLabel}`}</span>}
        {item.status === 'waiting' && <span className="text-xs font-medium text-state-needs">Waits for you in chat</span>}
        {item.status === 'denied' && <span className="text-xs text-muted-foreground">Denied</span>}
        {item.status === 'cancelled' && <span className="text-xs text-muted-foreground">Cancelled</span>}
        {at && <time dateTime={at} title={new Date(at).toLocaleString()} className="ml-auto text-xs text-muted-foreground">{whenText(at)}</time>}
      </div>
      <p className="whitespace-pre-wrap leading-relaxed">{long && !expanded ? item.text.slice(0, PREVIEW).trimEnd() + '…' : item.text}</p>
      <div className="flex items-center gap-3 text-xs">
        {long && <button type="button" className="min-h-6 shrink-0 font-medium text-primary hover:underline" aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}>{expanded ? 'Show less' : 'Read more'}</button>}
        <Link className="min-h-6 truncate leading-6 text-muted-foreground hover:underline" to={chatPath(workspace)}
          state={{ showConversation: { workspace, id: item.roomId } }} title={item.roomTitle}
          onClick={() => { floatingChatStore.setMode(workspace, 'chat'); floatingChatStore.reveal(workspace); }}>
          Open chat · {item.roomTitle}
        </Link>
      </div>
    </li>
  );
}

export function AgentMessages({ workspace }: { workspace: string }) {
  const busConnected = useEventBusConnected();
  const feed = useQuery({
    queryKey: ['agent-messages', workspace],
    queryFn: async ({ signal }): Promise<WorkspaceAgentMessagesResponse> => {
      const response = await dashboardSessionFetch(`${conversationPath(workspace)}/agent-messages`, { signal });
      if (!response.ok) throw new Error('Could not read agent messages.');
      return response.json();
    },
    refetchInterval: busConnected ? 60_000 : 30_000,
    retry: 1,
  });
  const [all, setAll] = useState(false);
  const items = feed.data?.items ?? [];
  // Pending requests stay visible even when undated. Legacy cancellations have no place in the latest list.
  const waiting = items.filter(item => item.status === 'waiting');
  const history = items.filter(item => item.status !== 'waiting').reverse();
  const recent = history.filter(item => item.at !== null);
  const latest = recent.slice(0, LATEST);
  const older = history.length - latest.length;
  const shown = all ? [...recent, ...history.filter(item => item.at === null)] : latest;
  const listed = [...waiting, ...shown];
  const exchange = feed.data?.activeExchange;
  return (
    <section className="space-y-2">
      <h3 className="font-semibold">Agent messages and handovers</h3>
      <p className="text-xs text-muted-foreground">Across all workspace chats
        {!!feed.data?.waitingCount && <span className="text-state-needs"> · {feed.data.waitingCount} waiting for you</span>}
        {exchange?.paused && ' · Current chat paused'}
      </p>
      {feed.isPending && <p role="status">Loading messages…</p>}
      {feed.isError && <p role="alert">Could not refresh agent messages. <Button size="xs" variant="outline" onClick={() => void feed.refetch()}>Retry</Button></p>}
      {feed.isSuccess && !items.length && <p className="text-muted-foreground">No agent messages or handovers yet.</p>}
      {listed.length > 0 && (
        <ol className="divide-y border-t">
          {listed.map(item =>
            <Message key={`${item.roomId}:${item.id}`} workspace={workspace} item={item} />)}
        </ol>
      )}
      {older > 0 && <Button size="sm" variant="outline" aria-expanded={all} onClick={() => setAll(!all)}>
        {all ? 'Show fewer messages' : `Show ${older} more`}
      </Button>}
    </section>
  );
}
