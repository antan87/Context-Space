/**
 * Compact pull request and comment cards shown under paragraphs in chat answers when the answer links
 * to one of this workspace's pull requests or comments. Reads from the shared `pullRequestQuery` cache.
 */
import {
  CircleCheck,
  CircleDashed,
  CircleX,
  GitMerge,
  GitPullRequest,
  GitPullRequestClosed,
  MessageSquare,
  MessageSquareDot,
  PanelRightOpen,
} from 'lucide-react';
import { useContext, type ReactNode } from 'react';
import { IconButton } from '../../design/index.js';
import { cn } from '../../lib/utils.js';
import { whenText } from '../plan/planView.js';
import {
  hostLabel, countChecks,
  openThreads,
  mergeStateFor,
  useMergePullRequest,
  usePullRequest,
  waitsFor,
} from './pullRequests.js';
import {
  findCommentInPullRequest,
  firstCommentLine,
  type PullRequestOpenTarget,
  type WorkspacePullRequestLink,
} from './pullRequestLinks.js';
import { MergeNow } from './PullRequestsView.js';
import { PullRequestCardsActive } from './pullRequestCardsActive.js';

const fileName = (path: string) => path.split('/').pop() ?? path;

/** How many checks are in one state, as a sign and a number; the words are in the tooltip and for screen readers. */
function Checks({ words, className, children }: { words: string; className?: string; children: ReactNode }) {
  return <span role="img" aria-label={words} title={words} className={cn('inline-flex items-center gap-1 tabular-nums', className)}>{children}</span>;
}

export interface ChatPullRequestCardProps {
  workspaceId: string;
  link: WorkspacePullRequestLink;
  canMerge: boolean;
  onShow: (target: PullRequestOpenTarget) => void;
}

export function ChatPullRequestCard({
  workspaceId,
  link,
  canMerge,
  onShow,
}: ChatPullRequestCardProps) {
  const view = usePullRequest(workspaceId, link.pr, useContext(PullRequestCardsActive));
  const merge = useMergePullRequest(workspaceId);

  // While loading or when GitHub did not answer, keep the plain link without showing an empty card or error box.
  // The same for a read of another GitHub repository (the remote changed since the list): only the linked PR shows.
  if (!view.data || view.data.hostRepo.toLowerCase() !== link.hostRepo.toLowerCase()) return null;
  const pr = view.data;

  if (link.kind === 'pr') {
    const counts = countChecks(pr.checks);
    const open = openThreads(pr);
    const threads = pr.threads.length;
    const waits = waitsFor(pr, counts);
    const mergeProblem = mergeStateFor(merge, pr).problem;

    const hostIcon = pr.state === 'MERGED'
      ? <GitMerge className="size-3.5 shrink-0 text-primary" aria-hidden="true" />
      : pr.state === 'CLOSED'
        ? <GitPullRequestClosed className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
        : <GitPullRequest className="size-3.5 shrink-0 text-success-foreground" aria-hidden="true" />;

    return (
      <div
        data-testid="chat-pr-card"
        className="not-prose my-2 rounded-card border border-border bg-card px-3 py-2 text-xs text-foreground"
      >
        <div className="flex items-center gap-1.5">
          {hostIcon}
          <span className="shrink-0 font-mono text-muted-foreground">#{pr.number}</span>
          <span className="min-w-0 flex-1 truncate font-medium text-foreground" title={pr.title}>
            {pr.title}
          </span>
          <span className="flex shrink-0 items-center gap-0.5">
            {pr.state === 'OPEN' && (
              <MergeNow pr={pr} merge={merge} canMerge={canMerge} />
            )}
            <IconButton
              label={`Show pull request #${pr.number}`}
              icon={<PanelRightOpen />}
              onClick={() => onShow({ repo: pr.repo, number: pr.number })}
            />
          </span>
        </div>
        <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-xs text-muted-foreground">
          {pr.state === 'MERGED' ? (
            <>
              <span>{`Merged ${whenText(pr.mergedAt ?? undefined)}`.trim()}</span>
              {mergeProblem && <span role="alert" className="text-destructive">{mergeProblem}</span>}
            </>
          ) : pr.state === 'CLOSED' ? (
            <>
              <span>Closed without merging</span>
              {mergeProblem && <span role="alert" className="text-destructive">{mergeProblem}</span>}
            </>
          ) : (
            <>
              {counts.failed > 0 && (
                <Checks words={`${counts.failed} failed`} className="text-destructive">
                  <CircleX className="size-3.5 shrink-0" aria-hidden="true" />{counts.failed}
                </Checks>
              )}
              {counts.running > 0 && (
                <Checks words={`${counts.running} running`}>
                  <CircleDashed className="size-3.5 shrink-0" aria-hidden="true" />{counts.running}
                </Checks>
              )}
              {counts.passed > 0 && (
                <Checks words={`${counts.passed} passed`} className="text-success-foreground">
                  <CircleCheck className="size-3.5 shrink-0" aria-hidden="true" />{counts.passed}
                </Checks>
              )}
              {threads > 0 && (
                open > 0 ? (
                  <span className="inline-flex items-center gap-1 text-warning-foreground">
                    <MessageSquareDot className="size-3.5 shrink-0" aria-hidden="true" />
                    {open} of {threads} open
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1">
                    <MessageSquare className="size-3.5 shrink-0" aria-hidden="true" />
                    {pr.threadsMore > 0
                      ? `${threads} read, none open; ${pr.threadsMore} more on ${hostLabel(pr.host)}`
                      : threads === 1 ? '1 comment answered' : `${threads} comments answered`}
                  </span>
                )
              )}
              {waits && <span className="min-w-0 truncate" title={waits}>{waits}</span>}
            </>
          )}
        </div>
      </div>
    );
  }

  const matched = findCommentInPullRequest(pr, link.commentId);
  if (!matched) return null;

  if (matched.kind === 'thread') {
    const location = matched.thread.path
      ? `${fileName(matched.thread.path)}${matched.thread.line !== null ? ` ${matched.thread.side === 'LEFT' ? 'old line' : 'line'} ${matched.thread.line}` : ''}`
      : null;
    const headline = firstCommentLine(matched.comment.body);
    return (
      <div
        data-testid="chat-pr-comment-card"
        className="not-prose my-2 rounded-card border border-border bg-card px-3 py-2 text-xs text-foreground"
      >
        <div className="flex items-center gap-1.5">
          <span className="shrink-0 font-medium text-foreground">{matched.comment.author}</span>
          <span className="text-muted-foreground" aria-hidden="true">·</span>
          {location ? (
            <span className="min-w-0 flex-1 truncate font-mono text-muted-foreground" title={matched.thread.path}>
              {location}
            </span>
          ) : (
            <span className="min-w-0 flex-1 truncate text-muted-foreground">#{pr.number}</span>
          )}
          <IconButton
            label={location ? `Show comment on ${location}` : `Show comment by ${matched.comment.author}`}
            icon={<PanelRightOpen />}
            onClick={() => onShow({ repo: pr.repo, number: pr.number, ...(!location ? { tab: 'comments' } : {}), comment: matched.comment.url })}
          />
        </div>
        {headline && (
          <p className="mt-1 break-words text-xs font-semibold leading-snug text-foreground">{headline}</p>
        )}
        {matched.reply && (
          <div className="mt-1.5 border-l-2 border-border pl-2.5 text-xs text-muted-foreground">
            <span className="font-medium text-foreground">{matched.reply.author}</span>
            {' · '}
            <span className="break-words">{firstCommentLine(matched.reply.body)}</span>
          </div>
        )}
      </div>
    );
  }

  const item = matched.kind === 'issue-comment' ? matched.comment : matched.review;
  const headline = firstCommentLine(item.body);
  return (
    <div
      data-testid="chat-pr-comment-card"
      className="not-prose my-2 rounded-card border border-border bg-card px-3 py-2 text-xs text-foreground"
    >
      <div className="flex items-center gap-1.5">
        <span className="shrink-0 font-medium text-foreground">{item.author}</span>
        <span className="text-muted-foreground" aria-hidden="true">·</span>
        <span className="min-w-0 flex-1 truncate text-muted-foreground">#{pr.number}</span>
        <IconButton
          label={`Show comment by ${item.author}`}
          icon={<PanelRightOpen />}
          onClick={() => onShow({ repo: pr.repo, number: pr.number, tab: 'comments', comment: item.url })}
        />
      </div>
      {headline && (
        <p className="mt-1 break-words text-xs font-semibold leading-snug text-foreground">{headline}</p>
      )}
    </div>
  );
}
