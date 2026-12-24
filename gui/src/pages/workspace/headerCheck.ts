import type { WorkspaceHeader } from '../../features/workspace-shell/WorkspaceHeader.js';
import type { summaryRepositories } from '../../features/overview/workspaceSummaryModel.js';
import type { useWorkspaceLifecycle } from '../../lib/api/workspaces.js';

type Lifecycle = NonNullable<ReturnType<typeof useWorkspaceLifecycle>['data']>;
type HeaderStatus = Parameters<typeof WorkspaceHeader>[0]['verification']['overallStatus'];

/** What the header says about the tests: the last report as a whole when it says more than its repositories, else what they add up to. */
export function headerCheck({ lifecycle, unreadable, repositories, onOverview }: {
  lifecycle: Pick<Lifecycle, 'report' | 'repoVerifications'> | undefined;
  /** The last read failed: what is known from before no longer counts. */
  unreadable: boolean;
  repositories: ReturnType<typeof summaryRepositories>['verification'];
  onOverview: boolean;
}): HeaderStatus {
  const report = unreadable ? undefined : lifecycle?.report?.overallStatus;
  if (report === 'fail' || report === 'timeout') return 'fail';
  // Older reports can record an aggregate pass or failure without listing per-repo proofs.
  const listsRepositories = Boolean(lifecycle?.repoVerifications?.length || lifecycle?.report?.repos?.length);
  if (!listsRepositories && (report === 'pass' || report === 'pass_dirty')) return 'pass';
  // The Overview hides the check while it loads, and says when it could not be read. Elsewhere it stays the quiet
  // "Not checked yet" until an answer arrives.
  return !onOverview && !lifecycle && (repositories === 'loading' || repositories === 'unknown') ? 'idle' : repositories;
}
