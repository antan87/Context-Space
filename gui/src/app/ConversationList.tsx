import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { conversationListQuery } from '../features/chat/conversationList.js';
import { ChatStatus } from '../features/chat/RunningSign.js';
import { workspaceDraftKeys } from '../lib/draftStorage.js';
import { cn } from '../lib/utils.js';
import { conversationStatus, useUnsentDrafts } from './useConversationMenuState.js';
import { listedConversations, shortConversationList } from './conversationRows.js';
import type { ConversationSummary } from '../../../src/agent/conversation-summary.js';
import type { Feature } from '../types.js';

const ROW = 'flex min-h-8 w-full items-center gap-2 rounded-md px-2 py-1 text-left text-[length:var(--type-ui-size)] hover:bg-accent';

/** The conversations of the open workspace: what each is about, who answers, and what it waits for. */
export function ConversationList({ workspace, shown, asked, onOpen, onNew }: {
  workspace: Feature;
  /** The one the workspace shows now, live. */
  shown: ConversationSummary | null;
  /** The plan or a terminal waits for an answer here. */
  asked: boolean;
  onOpen: (conversationId?: string) => void;
  onNew: () => void;
}) {
  const branch = workspace.branchName;
  const list = useQuery(conversationListQuery(branch));
  const unsent = useUnsentDrafts(workspaceDraftKeys(workspace).current).split('\n');
  const [all, setAll] = useState(false);
  const rows = listedConversations(list.data ?? [], shown)
    .map((item) => ({ ...item, ...conversationStatus(item, unsent.includes(item.id)) }));
  const visible = all ? rows : shortConversationList(rows, shown?.id);

  return <div className="mb-1 pl-4">
    {rows.length > 0 && <ul aria-label="Conversations">
      {visible.map(({ id, title, agent, status, waiting }) => {
        const current = id === shown?.id;
        const state = status ?? (current && asked ? 'Question' : undefined);
        return <li key={id}>
          <button type="button" aria-current={current && rows.length > 1 ? 'true' : undefined} onClick={() => onOpen(id)}
            className={cn(ROW, 'block', current && rows.length > 1 && 'bg-accent/60')}>
            <span className="block truncate font-medium" title={title}>{title}</span>
            <span className="block text-xs text-muted-foreground">
              {agent !== title && <>{agent}{state && ' · '}</>}
              <span className={waiting || (current && asked) ? 'text-warning-foreground' : undefined}><ChatStatus status={state} /></span>
            </span>
          </button>
        </li>;
      })}
    </ul>}
    {!rows.length && asked && <button type="button" className={cn(ROW, 'block')} onClick={() => onOpen()}>
      <span className="block truncate font-medium">Current conversation</span>
      <span className="block text-xs text-warning-foreground">Question</span>
    </button>}
    {(all || visible.length < rows.length) && <button type="button" className={cn(ROW, 'text-xs text-muted-foreground')}
      aria-expanded={all} onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${rows.length}`}</button>}
    <button type="button" className={cn(ROW, 'text-muted-foreground')} data-testid="menu-new-conversation" onClick={onNew}>
      <Plus size={14} /> New conversation{unsent.includes('unassigned') && <span className="ml-auto text-xs">Unsent</span>}
    </button>
  </div>;
}
