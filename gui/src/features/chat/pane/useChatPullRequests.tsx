import { useCallback, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { useSteadyCallback } from '../../../lib/useSteadyCallback.js';
import type { StepWait } from '../../../../../src/shared/step-wait.js';
import { ChatChecks } from '../../pulls/ChatChecks.js';
import { ChatPullRequestCard } from '../../pulls/ChatPullRequestCard.js';
import { matchWorkspacePullRequestLink, type WorkspacePullRequestLink } from '../../pulls/pullRequestLinks.js';
import { usePullRequests } from '../../pulls/pullRequests.js';
import { closeCodeWindow, invalidateReferenceIntent, isCodeWindowOpen, pullRequestRequests, type PullRequestOpenRequest } from '../../workspace-shell/openRequests.js';
import { browserPath, goToWorkspace, parseWorkspacePath } from '../../../lib/places/chatRoute.js';

/** The workspace's pull requests in its chat: a card under a message that names one, and the way to the PR view. */
export function useChatPullRequests(workspaceId: string, active: boolean, archived: boolean) {
  const navigate = useNavigate();
  const { data } = usePullRequests(workspaceId, active);
  const all = useMemo(() => data?.pullRequests ?? [], [data?.pullRequests]);
  const show = useSteadyCallback((target: PullRequestOpenRequest) => {
    // A file still being located would open over the PR view when it answers: this newer request wins.
    invalidateReferenceIntent();
    pullRequestRequests.open(workspaceId, target);
    if (isCodeWindowOpen(workspaceId)) closeCodeWindow(workspaceId, null);
    const here = parseWorkspacePath(browserPath());
    if (here?.workspace !== workspaceId || here.section !== 'pulls') goToWorkspace(navigate, workspaceId, 'pulls');
  });
  const cardsFor = useCallback((hrefs: string[]) => {
    const named = new Map<string, WorkspacePullRequestLink>();
    for (const href of hrefs) {
      const link = matchWorkspacePullRequestLink(href, all);
      if (link && !named.has(link.url)) named.set(link.url, link);
    }
    if (named.size === 0) return null;
    return <>{[...named].map(([url, link]) => <ChatPullRequestCard key={url} workspaceId={workspaceId} link={link} canMerge={!archived} onShow={show} />)}</>;
  }, [all, workspaceId, archived, show]);
  const checksFor = useCallback(({ prs, repo, currentBranch }: StepWait) => {
    // Two repositories can have the same number: then it is not known which.
    const named = all.filter((pr) => prs.length === 1 ? pr.number === prs[0] && (!repo || pr.url.toLowerCase().includes(`/${repo}/pull/`)) : currentBranch && pr.state === 'OPEN' && !pr.earlierBranch);
    return named.length === 1 ? <ChatChecks workspaceId={workspaceId} pr={named[0]!} active={active} onShow={show} /> : null;
  }, [all, workspaceId, active, show]);
  return {
    all,
    /** The one the person may want to ask about. */
    openOne: useMemo(() => (archived ? null : all.find(({ state }) => state === 'OPEN') ?? null), [archived, all]),
    show, cardsFor, checksFor,
  };
}
