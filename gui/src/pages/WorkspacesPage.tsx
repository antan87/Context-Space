import { FolderGit2 } from 'lucide-react';
import { useLocation } from 'react-router-dom';
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '../design/index.js';
import { parseWorkspacePath } from '../features/chat/chatRoute.js';
import { visibleSection, type WorkspaceSection } from '../features/workspace-shell/destinations.js';
import { WorkspaceView, type WorkspaceViewProps } from './workspace/WorkspaceView.js';

/** The workspace the address names, open at the section it names. */
export function WorkspacesPage({ selectedId, subTab, ...view }: WorkspaceViewProps & { selectedId: string | null; subTab: WorkspaceSection }) {
  const { pathname } = useLocation();
  const workspace = view.workspaces.find(({ branchName }) => branchName === selectedId);
  // An archived workspace shows only its record; deep links elsewhere land on its overview. With no section in the
  // address, it opens on that record rather than on the plan, where an active workspace opens.
  const archived = Boolean(workspace?.archivedAt);
  const namesNoSection = parseWorkspacePath(pathname) !== null && !/^\/workspaces\/[^/]+\/[^/]+/.test(pathname);
  return (
    <div className="flex flex-col flex-1 min-h-0 animate-fade-in w-full min-w-0 bg-transparent">
      {workspace
        ? <WorkspaceView {...view} workspace={workspace} section={archived && namesNoSection ? 'overview' : visibleSection(subTab, archived)} />
        : <NoWorkspace />}
    </div>
  );
}

function NoWorkspace() {
  return (
    <div className="flex-1 flex items-center justify-center p-8">
      <div className="max-w-md w-full">
        <Empty>
          <EmptyHeader>
            <EmptyMedia variant="icon"><FolderGit2 /></EmptyMedia>
            <EmptyTitle>No workspace selected</EmptyTitle>
            <EmptyDescription>Select a workspace from the sidebar to inspect git changes, context, or launch AI assistants.</EmptyDescription>
          </EmptyHeader>
        </Empty>
      </div>
    </div>
  );
}
