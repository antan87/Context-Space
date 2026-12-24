import { Ellipsis, Terminal } from 'lucide-react';
import type { ReactNode } from 'react';
import {
  IconButton, Menu, MenuGroup, MenuGroupLabel, MenuItem, MenuPopup, MenuSeparator, MenuTrigger,
} from '../../../design/index.js';
import { repoName } from '../../../lib/status.js';
import type { Feature } from '../../../types.js';
import { useWorkspaceRepositories } from '../../changes/deliveryRequests.js';
import { WhereAreWeSummary } from '../../progress/WhereAreWeStrip.js';
import type { useWhereAreWe } from '../../progress/useWhereAreWe.js';

/** Two slim lines, so the messages keep the room: whose chat this is, and where the work stands. */
export function ConversationHeader({ workspace, active, title, newConversation, onTerminal, strip, children }: {
  workspace: Feature;
  active: boolean;
  /** Nothing while an agent is chosen for a new chat. */
  title: string | undefined;
  /** Left out when there is no running chat: the end of the chat then offers it. */
  newConversation?: { disabled: boolean; onStart: () => void };
  onTerminal: () => void;
  strip: ReturnType<typeof useWhereAreWe>;
  /** The agents of the chat. */
  children: ReactNode;
}) {
  const repos = useWorkspaceRepositories(active ? workspace.branchName : null).data;
  return (
    <header className="@container shrink-0 border-b border-border px-4 py-1">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <h2 className="min-w-0 flex-1 truncate text-sm font-semibold" title={title}>{title ?? 'New conversation'}</h2>
        {children}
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
      <div className="-mx-1.5">
        <WhereAreWeSummary strip={strip} />
      </div>
    </header>
  );
}
