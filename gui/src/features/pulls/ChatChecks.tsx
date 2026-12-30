import type { ReactNode } from 'react';
import type { PullRequestOpenTarget } from './pullRequestLinks.js';
import { countChecks, usePullRequest, type PullRequestListItem } from './pullRequests.js';

/** How far the checks are that an agent waits for, "12 of 16 passed". A press shows the pull request. */
export function ChatChecks({ workspaceId, pr, active, onShow }: {
  workspaceId: string; pr: PullRequestListItem; active: boolean; onShow: (target: PullRequestOpenTarget) => void;
}): ReactNode {
  const { data } = usePullRequest(workspaceId, pr, active);
  if (!data) return null;
  const { passed, failed, running } = countChecks(data.checks);
  // GitHub sends the first 100: the rest count, but how they are is not known.
  const total = passed + failed + running + data.checksMore;
  if (!total) return null;
  return (
    // The line it is in can be pressed as a whole, for the steps: this lies above that.
    <button type="button" aria-label={`Show pull request #${pr.number}: ${passed} of ${total} checks passed${failed ? `, ${failed} failed` : ''}`}
      onClick={() => onShow({ repo: pr.repo, number: pr.number })}
      className="relative z-10 inline-flex min-h-6 shrink-0 items-center rounded-sm tabular-nums underline-offset-2 hover:text-foreground hover:underline focus-visible:outline-2 focus-visible:outline-ring">
      {passed} of {total} passed{failed > 0 && <><span aria-hidden="true">{' · '}</span><span className="text-destructive">{failed} failed</span></>}
    </button>
  );
}
