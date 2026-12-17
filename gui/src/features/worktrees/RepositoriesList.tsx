import { GitBranch, Wrench } from 'lucide-react';

import { IconButton } from '../../components/ui/icon-button.js';
import type { RepoWorktreeGroup } from './types.js';
import { isOffBranch } from './branchDrift.js';

export interface RepositoriesListProps {
  groups: readonly RepoWorktreeGroup[];
  /** Offered for a repository that is still your own checkout: make an editable copy for this workspace. */
  onPrepare?: (repoName: string) => void;
}

export function RepositoryIdentity({ group, showPath = false }: { group: RepoWorktreeGroup; showPath?: boolean }) {
  const current = group.worktrees[0];
  return <>
    <strong className="font-semibold">{group.repoName}</strong>
    <span className="font-mono text-muted-foreground"> · {current?.branchName ?? 'unknown'} → {current?.baseBranch ?? 'unknown'} · {group.isHostRepo ? 'read-only' : 'worktree'}{showPath && current?.worktreePath && ` ${current.worktreePath}`}</span>
  </>;
}

/**
 * The repositories of a workspace and the branch each is on, one plain line each. A repository
 * that is still your own checkout says so and offers the one thing to do about it. There are no
 * cards, no titles to edit and no tree: the editable copy and your original are the same
 * repository here, so only the one in use is shown.
 */
export function RepositoriesList({ groups, onPrepare }: RepositoriesListProps) {
  if (groups.length === 0) return <p className="px-1 py-1 text-xs text-muted-foreground">No repositories.</p>;
  return (
    <ul aria-label="Repositories" className="space-y-0.5">
      {groups.map((group) => {
        const current = group.worktrees[0];
        const changed = current?.dirtyFilesCount ?? null;
        const state = group.isHostRepo ? 'read-only' : changed === null ? '' : changed === 0 ? 'clean' : `${changed} changed`;
        return (
          <li key={group.repoName} className="flex items-start gap-2 rounded px-1 py-1 text-xs">
            <GitBranch aria-hidden="true" className="mt-0.5 size-3 shrink-0 text-muted-foreground" />
            <span className="min-w-0 flex-1 wrap-anywhere">
              <RepositoryIdentity group={group} showPath />
              {!group.isHostRepo && isOffBranch(current) && (
                <span className="block text-warning-foreground" data-testid={`off-branch-${group.repoName}`}>
                  workspace edits on <span className="font-mono">{current?.expectedBranch}</span>
                </span>
              )}
              {state && !group.isHostRepo && <span className="block text-muted-foreground">{state}</span>}
            </span>
            {group.isHostRepo && onPrepare && (
              <IconButton label={`Prepare ${group.repoName} for editing`} icon={<Wrench />} onClick={() => onPrepare(group.repoName)} />
            )}
          </li>
        );
      })}
    </ul>
  );
}
