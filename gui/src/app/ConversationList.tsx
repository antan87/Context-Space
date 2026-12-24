import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { conversationListQuery } from '../features/chat/conversationList.js';
import { workspaceDraftKeys } from '../lib/draftStorage.js';
import { cn } from '../lib/utils.js';
import { HarnessIcon } from '../components/icons/HarnessIcon.js';
import { harnessId } from '../components/icons/harnessNames.js';
import { MENU_ROW } from './menuRow.js';
import { MenuState } from './MenuState.js';
import { conversationStatus, useUnsentDrafts } from './useConversationMenuState.js';
import { listedConversations, shortConversationList } from './conversationRows.js';
import type { ConversationSummary } from '../../../src/agent/conversation-summary.js';
import type { Feature } from '../types.js';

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
        const state = current && asked && !waiting ? 'Question' : status;
        return <li key={id}>
          <button type="button" aria-current={current && rows.length > 1 ? 'true' : undefined} onClick={() => onOpen(id)}
            className={cn(MENU_ROW, current && rows.length > 1 && 'bg-accent/60')}>
            <span title={agent} className="relative inline-flex shrink-0 text-muted-foreground">
              <HarnessIcon harness={harnessId(agent)} className="size-3.5" />{agent !== title && <span className="sr-only">{agent}</span>}
            </span>
            <span className="min-w-0 flex-1 truncate" title={title}>{title}</span>
            {state && <MenuState state={state} />}
          </button>
        </li>;
      })}
    </ul>}
    {!rows.length && asked && <button type="button" className={MENU_ROW} onClick={() => onOpen()}>
      <span className="min-w-0 flex-1 truncate">Current conversation</span>
      <MenuState state="Question" />
    </button>}
    {(all || visible.length < rows.length) && <button type="button" className={cn(MENU_ROW, 'text-xs text-muted-foreground')}
      aria-expanded={all} onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${rows.length}`}</button>}
    <button type="button" className={cn(MENU_ROW, 'text-muted-foreground')} data-testid="menu-new-conversation" onClick={onNew}>
      <Plus size={14} /> New conversation{unsent.includes('unassigned') && <MenuState state="Unsent" className="ml-auto" />}
    </button>
  </div>;
}
