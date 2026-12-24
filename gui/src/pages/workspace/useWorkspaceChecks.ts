import { useEffect } from 'react';
import { useWorkspaceRepositories } from '../../features/changes/deliveryRequests.js';
import { useRepoChanges } from '../../features/changes/useRepoChanges.js';
import { cockpitStore, upcastWorkspaceToCockpit } from '../../features/cockpit/cockpitStore.js';
import { summaryRepositories, summarySource } from '../../features/overview/workspaceSummaryModel.js';
import { useWorkspaceLifecycle } from '../../lib/api/workspaces.js';
import type { Feature, WorkspaceStatus } from '../../types.js';
import { headerCheck } from './headerCheck.js';

/** What is known about the workspace's repositories, changes and tests, for its header, its Overview and the cockpit. */
export function useWorkspaceChecks({ workspace, status, onOverview, paused }: {
  workspace: Feature;
  status: WorkspaceStatus | undefined;
  onOverview: boolean;
  /** Review is open, and reads the changes itself. */
  paused: boolean;
}) {
  const id = workspace.branchName;
  const archived = Boolean(workspace.archivedAt);
  // The Overview says at once when something cannot be read, instead of after more tries.
  const retry = onOverview && !archived ? false : undefined;
  const lifecycle = useWorkspaceLifecycle(id, { retry });
  const { data } = lifecycle;
  const repositories = useWorkspaceRepositories(id);
  const { query: changesQuery } = useRepoChanges(id, { enabled: !archived, paused, retry });
  const changes = summarySource(changesQuery);
  const verification = summarySource({ ...lifecycle, data: data && (data.repoVerifications ?? data.report?.repos ?? []) });

  const live = repositories.data;
  useEffect(() => {
    const cockpit = upcastWorkspaceToCockpit(workspace, data?.lifecycle ?? null, status, undefined, data?.report ?? null, live);
    cockpitStore.setWorkspaceData({
      workspaceId: id,
      workspaceTitle: cockpit.workspaceTitle,
      workspaceIntent: cockpit.workspaceIntent,
      iterations: cockpit.iterations,
      worktrees: cockpit.worktrees,
      gateStatus: cockpit.gateStatus,
    });
  }, [workspace, id, status, data, live]);

  return {
    repositories, changes, verification,
    header: {
      overallStatus: headerCheck({
        lifecycle: data, unreadable: lifecycle.isError, onOverview,
        repositories: summaryRepositories({ repos: workspace.repos, changes, verification }).verification,
      }),
      durationMs: data?.report?.durationMs,
    },
  };
}
