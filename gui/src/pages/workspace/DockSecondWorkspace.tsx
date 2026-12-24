import { Columns2, FolderGit2 } from 'lucide-react';
import { Menu, MenuItem, MenuPopup, MenuTrigger } from '../../design/index.js';
import { useFloatingChat } from '../../features/chat/floatingChatStore.js';
import { cn } from '../../lib/utils.js';
import type { Feature } from '../../types.js';

/** Puts another workspace's chat beside the one on screen. */
export function DockSecondWorkspace({ workspaceId, workspaces, titleOf }: {
  workspaceId: string;
  workspaces: readonly Feature[];
  titleOf: (workspace: Feature) => string;
}) {
  const { activeTab, splitTab, setSplitTab } = useFloatingChat();
  // It docks beside the chat on screen, so only that workspace offers it.
  if (activeTab !== workspaceId) return null;
  return (
    <Menu>
      <MenuTrigger aria-label="Dock a second workspace" title="Dock a second workspace"
        className={cn(
          'grid size-7 place-items-center rounded-md border border-border/40 transition-colors cursor-pointer',
          splitTab ? 'text-primary bg-primary/10 border-primary/40' : 'text-muted-foreground bg-muted/20 hover:border-border/70 hover:bg-muted/40 hover:text-foreground'
        )}>
        <Columns2 size={13} />
      </MenuTrigger>
      <MenuPopup align="end" className="max-h-72 w-56 overflow-y-auto p-1.5">
        {splitTab && <MenuItem onClick={() => setSplitTab(null)} className="text-xs">Close docked workspace</MenuItem>}
        {workspaces.filter(({ branchName }) => branchName !== workspaceId).map((workspace) => (
          <MenuItem key={workspace.branchName} onClick={() => setSplitTab(workspace.branchName)} className="flex items-center gap-2 text-xs">
            <FolderGit2 className="size-3" />
            <span className="truncate" title={titleOf(workspace)}>{titleOf(workspace)}</span>
            {splitTab === workspace.branchName && <span className="ml-auto text-primary font-medium">Docked</span>}
          </MenuItem>
        ))}
        {workspaces.length < 2 && <p className="p-2 text-xs text-muted-foreground">Open another workspace to dock it here.</p>}
      </MenuPopup>
    </Menu>
  );
}
