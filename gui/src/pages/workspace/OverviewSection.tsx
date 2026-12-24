import { useLocation } from 'react-router-dom';
import { AddRepoPicker } from '../../components/AddRepoPicker.js';
import { WorkspaceSummary } from '../../features/overview/WorkspaceSummary.js';
import type { WorkspaceSection } from '../../features/workspace-shell/destinations.js';
import { showBoardOverview } from '../../features/workspace-shell/openRequests.js';
import type { useAddRepo } from '../../features/workspace-shell/useAddRepo.js';
import { WorkspaceDomainSettings } from '../../features/workspace-settings/WorkspaceDomainSettings.js';
import { useRepos } from '../../lib/api/repos.js';
import { repoName } from '../../lib/status.js';
import type { Feature } from '../../types.js';
import { MigrationNotice } from './MigrationNotice.js';
import { reposToAdd } from './reposToAdd.js';
import type { ShowToast } from './types.js';
import type { Migration } from './useMigration.js';
import type { useWorkspaceChecks } from './useWorkspaceChecks.js';

/** The Overview of an active workspace, with its repositories and settings. */
export function OverviewSection({ workspace, checks, addRepo, migration, onSection, onChanged, showToast }: {
  workspace: Feature;
  checks: Pick<ReturnType<typeof useWorkspaceChecks>, 'repositories' | 'changes' | 'verification'>;
  addRepo: ReturnType<typeof useAddRepo>;
  migration: Migration;
  onSection: (section: WorkspaceSection) => void;
  onChanged?: () => Promise<void>;
  showToast?: ShowToast;
}) {
  const id = workspace.branchName;
  const { state, key } = useLocation();
  const { data: repos = [] } = useRepos();
  const askToAdd = (repoPath: string) => {
    const effect = workspace.mode === 'in-place'
      ? 'This maps the repository and updates analysis.'
      : 'This creates a new git worktree and re-runs analysis.';
    if (window.confirm(`Add repository "${repoName(repoPath)}" to this workspace?\n${effect}`)) addRepo.mutate({ workspace: id, repoPath });
  };
  return (
    <WorkspaceSummary
      workspace={workspace}
      settingsRequest={state?.workspaceSettings ? key : undefined}
      changes={checks.changes}
      verification={checks.verification}
      repositories={checks.repositories}
      onBoard={() => { showBoardOverview(id); onSection('board'); }}
      onChat={() => onSection('chat')}
      onConfigureSkills={() => onSection('skills')}
      addRepo={<AddRepoPicker label="Add repo" repos={reposToAdd(repos, workspace)} disabled={addRepo.isPending} onAdd={askToAdd} />}
      settings={<>
        <WorkspaceDomainSettings workspace={workspace} open={state?.workspaceSettings === 'brief'} openKey={key}
          onWorkspaceChanged={onChanged} showToast={showToast} />
        <MigrationNotice migration={migration} />
      </>}
    />
  );
}
