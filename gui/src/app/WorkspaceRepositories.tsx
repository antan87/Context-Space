import { GitBranch } from 'lucide-react';
import { IconButton } from '../design/index.js';
import { RepositoriesList } from '../features/worktrees/RepositoriesList.js';
import type { RepoWorktreeGroup } from '../features/worktrees/types.js';

interface RepositoriesToggleProps {
  open: boolean;
  /** One of its repositories is still the developer's own checkout, which has to be prepared before it can be edited. */
  needsPreparing: boolean;
  /** One of its folders is on a different branch than the one this workspace edits on. */
  branchChanged?: boolean;
  onToggle: () => void;
}

function repoStatus(needsPreparing: boolean, branchChanged: boolean): string | undefined {
  if (needsPreparing && branchChanged) return 'One repo needs preparing and another is on a different branch than this workspace edits on';
  if (needsPreparing) return 'One repo is still your own checkout and needs preparing before it can be edited';
  if (branchChanged) return 'One repo is on a different branch than this workspace edits on';
}

/** The button on a workspace's row that folds its repositories and branches open. */
export function RepositoriesToggle({ open, needsPreparing, branchChanged = false, onToggle }: RepositoriesToggleProps) {
  return (
    <IconButton
      label={open ? 'Hide repos' : 'Show repos'}
      icon={<>
        <GitBranch aria-hidden="true" className="size-3" />
        {(needsPreparing || branchChanged) && <span aria-hidden="true" className="absolute right-0.5 top-0.5 size-1.5 rounded-full bg-warning-foreground" />}
      </>}
      onClick={onToggle}
      aria-expanded={open}
      aria-description={repoStatus(needsPreparing, branchChanged)}
      className="text-muted-foreground hover:text-foreground"
    />
  );
}

interface RepositoriesPanelProps {
  groups: readonly RepoWorktreeGroup[];
  /** An archived workspace is a record, so its repositories cannot be prepared for editing. */
  archived: boolean;
  onPrepare: (repoName: string) => void;
}

/** Its repositories and branches, folded out under the row. */
export function RepositoriesPanel({ groups, archived, onPrepare }: RepositoriesPanelProps) {
  return (
    <div className="mt-1 mb-1 ml-2 border-l border-border/60 pl-2">
      <RepositoriesList groups={groups} onPrepare={archived ? undefined : onPrepare} />
    </div>
  );
}
