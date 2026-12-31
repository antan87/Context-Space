import { useQuery } from '@tanstack/react-query';
import { Ellipsis, Terminal } from 'lucide-react';
import {
  IconButton, Menu, MenuGroup, MenuGroupLabel, MenuItem, MenuPopup, MenuSeparator, MenuTrigger,
} from '../../../design/index.js';
import { repoName } from '../../../lib/status.js';
import type { Feature } from '../../../types.js';
import { useWorkspaceRepositories } from '../../changes/deliveryRequests.js';
import { WhereAreWeSummary } from '../../progress/WhereAreWeStrip.js';
import type { useWhereAreWe } from '../../progress/useWhereAreWe.js';
import { conversationListQuery } from '../conversationList.js';

/**
 * One slim line, so the messages keep the room: where the work stands. The chat's name shows only when the workspace
 * has more than one conversation to tell apart; a screen reader always gets it.
 */
export function ConversationHeader({ workspace, active, title, newConversation, onTerminal, strip }: {
  workspace: Feature;
  active: boolean;
  /** Nothing while an agent is chosen for a new chat. */
  title: string | undefined;
  /** Left out when there is no running chat: the end of the chat then offers it. */
  newConversation?: { disabled: boolean; onStart: () => void };
  onTerminal: () => void;
  strip: ReturnType<typeof useWhereAreWe>;
}) {
  const repos = useWorkspaceRepositories(active ? workspace.branchName : null).data;
  const several = (useQuery({ ...conversationListQuery(workspace.branchName), enabled: active }).data?.length ?? 0) > 1;
  return (
    <header className="@container shrink-0 border-b border-border px-4 py-1">
      <div className="flex items-center gap-2">
        <h2 className={several ? 'max-w-[30%] shrink-0 truncate text-xs font-semibold' : 'sr-only'} title={title}>{title ?? 'New conversation'}</h2>
        <div className="-ml-1.5 min-w-0 flex-1">
          <WhereAreWeSummary strip={strip} />
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <Menu>
            <MenuTrigger render={<IconButton label="Conversation options" icon={<Ellipsis />} />} />
            <MenuPopup align="end">
              {newConversation && <MenuItem disabled={newConversation.disabled} onClick={newConversation.onStart}>New conversation</MenuItem>}
              <MenuItem onClick={onTerminal}><Terminal className="size-4" /> Open terminal</MenuItem>
              <MenuSeparator />
              <MenuGroup>
                <MenuGroupLabel>Works in</MenuGroupLabel>
                <div data-testid="conversation-location" className="max-w-72 space-y-0.5 px-2 pb-1.5 text-xs break-words text-muted-foreground">
                  {repos?.length ? repos.map((repo) => (
                    <p key={repo.path} title={repo.path}>
                      {repo.name} · {repo.branch?.replace(/^refs\/heads\//, '') ?? 'Detached'} · {repo.editable ? 'worktree' : 'read-only checkout'}
                    </p>
                  )) : workspace.repos.map((repo) => <p key={repo}>{repoName(repo)}</p>)}
                  {!repos?.length && !workspace.repos.length && 'No repository'}
                </div>
              </MenuGroup>
            </MenuPopup>
          </Menu>
        </div>
      </div>
    </header>
  );
}
