import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { MessageSquare, SquarePen } from 'lucide-react';
import { IconButton } from '../design/index.js';
import { conversationListQuery } from '../features/chat/conversationList.js';
import { useEventBusConnected } from '../lib/api/useAppEventBus.js';
import { workspaceDraftKeys } from '../lib/draftStorage.js';
import { cn } from '../lib/utils.js';
import { HarnessIcon } from '../components/icons/HarnessIcon.js';
import { MENU_ROW } from './menuRow.js';
import { MenuState } from './MenuState.js';
import { conversationStatus, useUnsentDrafts } from './useConversationMenuState.js';
import { listedConversations, shortConversationList } from './conversationRows.js';
import type { ConversationSummary } from '../../../src/agent/conversation-summary.js';
import type { Feature } from '../types.js';

/**
 * The way to the chat of the open workspace, with what it waits for. More than one conversation makes a list under it:
 * what each is about, who answers, and what it waits for.
 */
export function ConversationList({ workspace, shown, asked, current: open, tab, onOpen, onNew }: {
  workspace: Feature;
  /** The one the workspace shows now, live. */
  shown: ConversationSummary | null;
  /** The plan or a terminal waits for an answer here. */
  asked: boolean;
  /** The chat is the page that shows. */
  current: boolean;
  /** The workspace is one of the open tabs. */
  tab: boolean;
  onOpen: (conversationId?: string) => void;
  onNew: () => void;
}) {
  const branch = workspace.branchName;
  const busConnected = useEventBusConnected();
  const list = useQuery(conversationListQuery(branch, busConnected));
  const unsent = useUnsentDrafts(workspaceDraftKeys(workspace).current).split('\n');
  const [all, setAll] = useState(false);
  const rows = listedConversations(list.data ?? [], shown)
    .map((item) => ({ ...item, ...conversationStatus(item, unsent.includes(item.id)) }));
  const visible = all ? rows : shortConversationList(rows, shown?.id);

  const several = rows.length > 1;
  const only = several ? undefined : rows[0];
  // In a list the row of the shown one says it.
  const state = asked && !only?.waiting && !(several && rows.some(({ id }) => id === shown?.id)) ? 'Question' : only?.status;

  return <>
    <div className="flex items-center gap-0.5">
      <button type="button" aria-label="Conversation" aria-description={[only?.title, state].filter(Boolean).join(', ') || undefined}
        title={only && `${only.title}\n${only.agent}`} aria-current={open ? 'page' : undefined} data-sidebar-session={tab ? branch : undefined}
        className={cn(MENU_ROW, 'min-w-0 flex-1 aria-[current=page]:bg-primary/10 aria-[current=page]:font-semibold aria-[current=page]:text-primary')}
        onClick={() => onOpen()}>
        <MessageSquare size={15} className="shrink-0" /> <span className="min-w-0 flex-1 truncate">Conversation</span>
        {state && <MenuState state={state} />}
      </button>
      {unsent.includes('unassigned') && <MenuState state="Unsent" />}
      <IconButton label="New conversation" icon={<SquarePen />} data-testid="menu-new-conversation" onClick={onNew} />
    </div>
    {several && <ul aria-label="Conversations" className="pl-4">
      {visible.map(({ id, title, agent, status, waiting }) => {
        const current = id === shown?.id;
        const state = current && asked && !waiting ? 'Question' : status;
        return <li key={id}>
          <button type="button" aria-current={current ? 'true' : undefined} onClick={() => onOpen(id)}
            className={cn(MENU_ROW, current && 'bg-accent/60')}>
            <span title={agent} className="relative inline-flex shrink-0 text-muted-foreground">
              <HarnessIcon harness={agent} className="size-3.5" />{agent !== title && <span className="sr-only">{agent}</span>}
            </span>
            <span className="min-w-0 flex-1 truncate" title={title}>{title}</span>
            {state && <MenuState state={state} />}
          </button>
        </li>;
      })}
    </ul>}
    {(all || visible.length < rows.length) && <button type="button" className={cn(MENU_ROW, 'pl-6 text-xs text-muted-foreground')}
      aria-expanded={all} onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${rows.length}`}</button>}
  </>;
}
