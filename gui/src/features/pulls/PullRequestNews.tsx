/**
 * One quiet line above the chat's message box when someone commented on the work's pull request, on GitHub or Azure
 * DevOps: who, on what, and where, with Show. It goes when it is shown, dismissed, answered or resolved.
 */
import { useQueries } from '@tanstack/react-query';
import { MessageSquareDot, PanelRightOpen, X } from 'lucide-react';
import { useEffect, useSyncExternalStore } from 'react';
import { IconButton } from '../../design/index.js';
import { pullRequestQuery, type PullRequestListItem } from './pullRequests.js';
import type { PullRequestOpenTarget } from './pullRequestLinks.js';
import { pullRequestNews, pullRequestNewsSeen } from './commentNews.js';

/** Each read asks the host for the whole pull request, so only the first few open ones, every other minute. */
const MAX_WATCHED = 4;
const READ_EVERY_MS = 120_000;

export function PullRequestNews({ workspaceId, prs, active, onShow }: {
  workspaceId: string;
  prs: readonly PullRequestListItem[];
  active: boolean;
  onShow: (target: PullRequestOpenTarget) => void;
}) {
  const seen = useSyncExternalStore(pullRequestNewsSeen.subscribe, pullRequestNewsSeen.getSeen);
  const views = useQueries({
    queries: prs.filter((pr) => pr.state === 'OPEN').slice(0, MAX_WATCHED).map((pr) => ({
      ...pullRequestQuery(workspaceId, pr, active),
      refetchInterval: active ? READ_EVERY_MS : (false as const),
    })),
  }).flatMap(({ data }) => (data ? [data] : []));

  useEffect(() => { if (active) for (const view of views) pullRequestNewsSeen.startFrom(view); });

  const newest = views
    .flatMap((view) => { const news = pullRequestNews(view, seen); return news ? [{ view, news }] : []; })
    .sort((a, b) => b.news.at - a.news.at)[0];

  return (
    // Always here, so a screen reader says the line when it appears.
    <div aria-live="polite">
      {newest && (
        <div data-testid="pr-news" className="mb-1.5 flex items-center gap-1.5 text-xs text-muted-foreground">
          <MessageSquareDot className="size-3.5 shrink-0" aria-hidden="true" />
          <span className="min-w-0 flex-1 truncate" title={`${newest.news.text}\n${newest.view.title}`}>{newest.news.text}</span>
          <IconButton label={`Show the comments on #${newest.view.number}`} icon={<PanelRightOpen />}
            onClick={() => { onShow(newest.news.target); pullRequestNewsSeen.markSeen(newest.view); }} />
          <IconButton label="Dismiss" icon={<X />} onClick={() => pullRequestNewsSeen.markSeen(newest.view)} />
        </div>
      )}
    </div>
  );
}
