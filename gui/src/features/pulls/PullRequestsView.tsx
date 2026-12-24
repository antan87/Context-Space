/**
 * Pull requests, beside the chat: where the workspace's pull request is (checks, comments, what it waits for), its
 * code with each comment at its line, the comments with their replies, and the checks. Agents do the work; this is
 * where the person looks in when they want to, without opening GitHub.
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Check, ChevronDown, ChevronUp, CircleCheck, CircleDashed, CircleDot, CircleMinus, CircleX, ExternalLink, GitMerge, History, MessageSquare, MessageSquareDot, MessageSquareShare, RefreshCw, Search, X } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { ChatMarkdown } from '../../components/ChatMarkdown.js';
import { IconButton, Spinner } from '../../design/index.js';
import { cn } from '../../lib/utils.js';
import { useDiffTokens } from './useDiffTokens.js';
import { whenText } from '../plan/planView.js';
import {
  hostLabel, askAboutText, countChecks, mergeStateFor, mergeTargetOf, openThreads, readPullRequestsAgain, sameMergeTarget, useMergePullRequest, usePullRequest, usePullRequests, waitsFor,
  type CheckState, type DiffLine, type PullRequestCheck, type PullRequestFile, type PullRequestListItem,
  type PullRequestThread, type PullRequestView,
  type MergeTarget,
} from './pullRequests.js';
import { pullRequestRequests, usePullRequestRequest, type OpenRequest, type PullRequestOpenRequest } from '../workspace-shell/openRequests.js';
import { resolvePullRequestTarget } from './pullRequestLinks.js';
import { pullRequestNewsSeen } from './pullRequestNews.js';
import type { PullRequestTab } from '../../../../src/shared/screen.js';
/** A line of the diff: in the new file (RIGHT) or the old one (LEFT), as GitHub places a comment. */
type Spot = { line: number; side: 'LEFT' | 'RIGHT' } | null;
type GoTo = (path: string, spot: Spot) => void;

const fileName = (path: string) => path.split('/').pop() ?? path;
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
const prKey = (pr: Pick<PullRequestListItem, 'repo' | 'number'>) => `${pr.repo}#${pr.number}`;

/** Puts text into the chat's draft and shows the chat. */
type Ask = (text: string) => void;

/** Summary of the pull request currently shown in PullRequestsView, for Go to file (Ctrl+P). */
export interface ShownPullRequest {
  repo: string;
  number: number;
  files: string[];
  currentFile: string | null;
}

/** External request from Go to file (Ctrl+P) to show a file (and optional line) in the Code tab. */
export interface PullRequestJump {
  /** The pull request it is for: another one shown by then ignores it. */
  repo: string;
  number: number;
  path: string;
  line?: number;
  seq: number;
}

/** `canMerge` is false for archived work: nothing is merged from it. */
export function PullRequestsView({
  workspaceId,
  active,
  onAsk,
  canMerge = true,
  onOpenGoToFile,
  onShownPrChange,
  jump,
}: {
  workspaceId: string;
  active: boolean;
  onAsk?: Ask;
  canMerge?: boolean;
  onOpenGoToFile?: () => void;
  onShownPrChange?: (shown: ShownPullRequest | null) => void;
  jump?: PullRequestJump | null;
}) {
  const list = usePullRequests(workspaceId, active);
  const queryClient = useQueryClient();
  const prRequest = usePullRequestRequest(workspaceId);
  const [chosen, setChosen] = useState<string | null>(null);
  const prs = useMemo(() => list.data?.pullRequests ?? [], [list.data?.pullRequests]);
  const current = prs.find((p) => prKey(p) === chosen) ?? prs[0] ?? null;
  const view = usePullRequest(workspaceId, current, active);

  // Select the pull request requested by a chat card or show_in_reader event once the list is ready.
  useEffect(() => {
    if (!active || !prRequest || !list.isSuccess) return;
    const req = prRequest.request;
    const match = prs.find((p) =>
      (!req.repo || p.repo.toLowerCase() === req.repo.toLowerCase())
      && (req.number === undefined || p.number === req.number),
    ) ?? (!req.repo && req.number === undefined ? prs.find((p) => p.state === 'OPEN') ?? prs[0] : undefined);
    if (match) {
      const key = prKey(match);
      if (!current || prKey(current) !== key) setChosen(key);
    } else if (!list.data.pending) {
      pullRequestRequests.acknowledge(workspaceId, prRequest.id);
    }
  }, [active, prRequest, list.isSuccess, list.data?.pending, prs, current, workspaceId]);

  // Clear shown PR when none is displayed (an error shows instead, even with older data cached) or when this view unmounts.
  useEffect(() => {
    if (!current || !view.data || view.isError || list.isError) onShownPrChange?.(null);
  }, [current, view.data, view.isError, list.isError, onShownPrChange]);
  useEffect(() => () => { onShownPrChange?.(null); }, [onShownPrChange]);

  // Here, above the pull request shown: it stays while another one is chosen and read, so a refusal is not lost.
  const merge = useMergePullRequest(workspaceId);

  // An explicit Read again asks GitHub, past the server's few minutes of cache.
  const refresh = () => readPullRequestsAgain(queryClient, workspaceId);

  if (list.isPending) return <Loading text="Reading this work’s pull requests" />;
  if (list.isError) return <Problem text={list.error.message} onRetry={refresh} />;
  if (!current) {
    return (
      <div className="space-y-3 text-sm">
        <div className="flex items-center gap-1">
          <p className="min-w-0 flex-1 text-foreground">{list.data.pending ? `${list.data.hosts?.map(hostLabel).join(' and ') || hostLabel()} is still answering…` : 'This work has no pull request yet.'}</p>
          <IconButton label={`Look on ${list.data.hosts?.map(hostLabel).join(' and ') || hostLabel()} again`} icon={<RefreshCw className={cn(list.isFetching && 'animate-spin motion-reduce:animate-none')} />} onClick={refresh} />
        </div>
        {list.data.notes.map((n) => <p key={n.repo} className="text-xs text-muted-foreground"><b className="font-medium text-foreground">{n.repo}</b> · {n.note}</p>)}
        <p className="text-xs text-muted-foreground">When an agent opens one for this branch, it shows here.</p>
      </div>
    );
  }

  return (
    <div className="space-y-4" data-testid="pull-request-view">
      {prs.length > 1 && (
        <label className="flex items-center gap-2 text-xs text-muted-foreground">
          <span className="shrink-0">Pull request</span>
          <select className="min-h-7 min-w-0 flex-1 truncate rounded-md border border-border bg-background px-2 text-xs text-foreground" value={prKey(current)} onChange={(e) => {
            // Your own choice wins over a request from the chat that is still waiting (say, for a PR GitHub did not read).
            pullRequestRequests.discard(workspaceId);
            setChosen(e.target.value);
          }}>
            {prs.filter((p) => !p.earlierBranch).map(prOption)}
            {prs.some((p) => p.earlierBranch) && <optgroup label="Earlier branches">{prs.filter((p) => p.earlierBranch).map(prOption)}</optgroup>}
          </select>
        </label>
      )}
      {current.earlierBranch && (
        <p className="text-xs text-muted-foreground">
          From an earlier branch. {list.data.notes.find((n) => n.repo === current.repo && n.note.startsWith('No pull request for'))?.note}
        </p>
      )}
      {list.data.notes.filter(n => n.note.includes('Azure DevOps')).map(n => <p key={n.repo} className="text-xs text-muted-foreground"><b className="font-medium text-foreground">{n.repo}</b> · {n.note}</p>)}
      {view.isPending ? <Loading text={`Reading #${current.number} from ${hostLabel(current.host)}`} />
        : view.isError ? <Problem text={view.error.message} onRetry={() => void view.refetch()} />
          : <PullRequest workspaceId={workspaceId} active={active} merge={merge} pr={view.data} refreshing={view.isFetching} onRefresh={() => { refresh(); void view.refetch(); }} readAt={view.dataUpdatedAt} readAgain={view.refetch} onAsk={onAsk} canMerge={canMerge} onOpenGoToFile={onOpenGoToFile} onShownPrChange={onShownPrChange} jump={jump} prRequest={prRequest} />}
    </div>
  );
}

const prOption = (p: PullRequestListItem) => (
  <option key={prKey(p)} value={prKey(p)}>{p.repo} #{p.number} · {p.title}{p.state !== 'OPEN' ? ` (${p.state.toLowerCase()})` : ''}</option>
);

function Loading({ text }: { text: string }) {
  return <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground"><Spinner role="presentation" aria-hidden="true" className="size-4" />{text}</p>;
}

function Problem({ text, onRetry }: { text: string; onRetry: () => void }) {
  return (
    <div role="alert" className="flex items-start gap-2 text-sm">
      <p className="min-w-0 flex-1 text-foreground">{text}</p>
      <IconButton label="Try again" icon={<RefreshCw />} onClick={onRetry} />
    </div>
  );
}

function PullRequest({ workspaceId, active, merge, pr, readAt, refreshing, onRefresh, readAgain, onAsk, canMerge, onOpenGoToFile, onShownPrChange, jump, prRequest }: {
  workspaceId: string;
  active: boolean;
  merge: ReturnType<typeof useMergePullRequest>;
  pr: PullRequestView;
  /** When the shown `pr` was read. */
  readAt: number;
  refreshing: boolean;
  onRefresh: () => void;
  /** Reads this pull request from GitHub again, past the few seconds it is kept. Answers when its newest read was. */
  readAgain?: () => Promise<{ dataUpdatedAt: number }>;
  onAsk?: Ask;
  canMerge: boolean;
  onOpenGoToFile?: () => void;
  onShownPrChange?: (shown: ShownPullRequest | null) => void;
  jump?: PullRequestJump | null;
  prRequest?: OpenRequest<PullRequestOpenRequest> | null;
}) {
  const [tab, setTab] = useState<PullRequestTab>('code');
  const [file, setFile] = useState<string | null>(null);
  const [spot, setSpot] = useState<Spot>(null);
  const [highlightedCommentUrl, setHighlightedCommentUrl] = useState<string | null>(null);
  const [jumpSeq, setJumpSeq] = useState(0);
  const [scrollSeq, setScrollSeq] = useState(0);
  const handledJumpRef = useRef(0);
  const handledRequestRef = useRef(0);
  // A request whose comment is newer than this read: read once more before giving up on finding it. The read can be back
  // a moment before `pr` holds it, so the request waits until what shows is that read (`until`), not until the read ends.
  const [readAgainFor, setReadAgainFor] = useState<{ id: number; until: number | null } | null>(null);
  const waitingForRead = readAgainFor !== null && (readAgainFor.until === null || readAt < readAgainFor.until);
  const readAgainStartedRef = useRef(0);
  const counts = countChecks(pr.checks);
  const open = openThreads(pr);
  const commentCount = pr.threads.length + pr.reviews.length + (pr.issueComments?.length ?? 0);

  // Another pull request starts at its first file. Only a change of pull request resets: a mount (or React's second
  // mount in development) keeps what a jump or a request from the chat has just chosen.
  const shownPrRef = useRef(`${pr.repo}#${pr.number}`);
  useEffect(() => {
    const shown = `${pr.repo}#${pr.number}`;
    if (shownPrRef.current === shown) return;
    shownPrRef.current = shown;
    setFile(null); setSpot(null); setHighlightedCommentUrl(null); setJumpSeq(0);
  }, [pr.repo, pr.number]);

  // Apply external Go to file jump into this PR's Code tab (moves focus to the diff).
  useEffect(() => {
    if (!jump || jump.seq === handledJumpRef.current || jump.repo !== pr.repo || jump.number !== pr.number) return;
    handledJumpRef.current = jump.seq;
    // A Go to file the person chose wins over a chat request still waiting on a fresh read.
    if (waitingForRead) {
      pullRequestRequests.discard(workspaceId);
      setReadAgainFor(null);
    }
    setTab('code');
    setFile(jump.path);
    setSpot(jump.line ? { line: jump.line, side: 'RIGHT' } : null);
    setHighlightedCommentUrl(null);
    setJumpSeq(jump.seq);
  }, [jump, pr.repo, pr.number, waitingForRead, workspaceId]);

  // Apply external request from chat cards or show_in_reader without stealing focus from the chat message box.
  useEffect(() => {
    if (!prRequest || prRequest.id === handledRequestRef.current) return;
    const req = prRequest.request;
    if (req.repo && req.repo.toLowerCase() !== pr.repo.toLowerCase()) return;
    if (req.number !== undefined && req.number !== pr.number) return;
    const resolved = resolvePullRequestTarget(pr, req);
    // A comment newer than this read: open the tab now, read once more, and place the comment when the read is back.
    const missing = Boolean(req.comment) && !resolved.commentUrl && Boolean(readAgain);
    if (missing && readAgainFor?.id !== prRequest.id) {
      const id = prRequest.id;
      if (readAgainStartedRef.current === id) return;
      readAgainStartedRef.current = id;
      setReadAgainFor({ id, until: null });
      setTab(resolved.tab);
      const readUntil = (until: number) => setReadAgainFor((state) => (state?.id === id ? { id, until } : state));
      void readAgain!().then((read) => readUntil(read.dataUpdatedAt), () => readUntil(0));
      return;
    }
    if (missing && waitingForRead) return;
    handledRequestRef.current = prRequest.id;
    setTab(resolved.tab);
    setFile(resolved.file);
    setSpot(resolved.spot);
    setHighlightedCommentUrl(resolved.commentUrl);
    setJumpSeq(0);
    setScrollSeq((seq) => seq + 1);
    pullRequestRequests.acknowledge(workspaceId, prRequest.id);
  }, [prRequest, pr, workspaceId, readAgain, readAgainFor, waitingForRead]);

  // The file shown: the chosen one, even one GitHub did not list, else the first.
  const currentFilePath = file ?? pr.files[0]?.path ?? null;
  const prFilePaths = useMemo(() => pr.files.map((f) => f.path), [pr.files]);
  useEffect(() => {
    onShownPrChange?.({ repo: pr.repo, number: pr.number, files: prFilePaths, currentFile: currentFilePath });
  }, [onShownPrChange, pr.repo, pr.number, prFilePaths, currentFilePath]);

  // Every comment is on the screen in Comments, so none of them is news in the chat after that.
  useEffect(() => {
    if (active && tab === 'comments') pullRequestNewsSeen.markSeen(pr);
  }, [active, tab, pr]);

  // The person's own choice of tab or file wins over a chat request still waiting on a fresh read.
  const dropWaitingReveal = () => {
    if (waitingForRead) {
      pullRequestRequests.discard(workspaceId);
      setReadAgainFor(null);
    }
  };
  const goTo: GoTo = (path, at) => {
    dropWaitingReveal();
    setTab('code');
    setFile(path);
    setSpot(at);
    setHighlightedCommentUrl(null);
  };

  const tabs: Array<[PullRequestTab, string]> = [
    ['code', `Code · ${pr.files.length + pr.filesMore} files`],
    ['comments', `Comments · ${commentCount}`],
    ['checks', `Checks · ${pr.checks.length + pr.checksMore}`],
  ];

  return (
    <article aria-label={`Pull request #${pr.number}`} className="space-y-3">
      <header className="space-y-1">
        <div className="flex items-start gap-1">
          <h2 className="min-w-0 flex-1 text-base font-semibold leading-snug text-foreground">{pr.title}</h2>
          <IconButton label={`Read it again from ${hostLabel(pr.host)}`} icon={<RefreshCw className={cn(refreshing && 'animate-spin motion-reduce:animate-none')} />} onClick={onRefresh} />
          <a href={pr.url} target="_blank" rel="noreferrer" aria-label={`Open #${pr.number} on ${hostLabel(pr.host)}`} title={`Open #${pr.number} on ${hostLabel(pr.host)}`}
            className="inline-flex size-6 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground">
            <ExternalLink className="size-3.5" />
          </a>
        </div>
        <p className="text-xs text-muted-foreground">
          {hostLabel(pr.host)} #{pr.number} · <b className="font-medium text-foreground">{pr.repo}</b> <span className="font-mono">{pr.head} → {pr.base}</span> · {pr.commits > 0 && <>{plural(pr.commits, 'commit')} · </>}<span className="text-success-foreground">+{pr.additions}</span> <span className="text-destructive">−{pr.deletions}</span>
        </p>
      </header>

      <Status merge={merge} pr={pr} counts={counts} open={open} canMerge={canMerge} />

      <div role="tablist" aria-label="Pull request" className="flex gap-1 border-b border-border">
        {tabs.map(([id, label]) => (
          <button key={id} type="button" role="tab" id={`pr-tab-${id}`} aria-selected={tab === id} aria-controls={`pr-panel-${id}`}
            className={cn('-mb-px min-h-8 border-b-2 px-2 text-xs', tab === id ? 'border-primary font-medium text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground')}
            onClick={() => { dropWaitingReveal(); setTab(id); }}>{label}</button>
        ))}
      </div>
      <div role="tabpanel" id={`pr-panel-${tab}`} aria-labelledby={`pr-tab-${tab}`}>
        {tab === 'code' && <Code pr={pr} file={file} spot={spot} jumpSeq={jumpSeq} scrollSeq={scrollSeq} highlightedCommentUrl={highlightedCommentUrl} onFile={(p) => { dropWaitingReveal(); setFile(p); setSpot(null); setJumpSeq(0); setHighlightedCommentUrl(null); }} onAsk={onAsk} onOpenGoToFile={onOpenGoToFile} />}
        {tab === 'comments' && <Comments pr={pr} onGoTo={goTo} onAsk={onAsk} highlightedCommentUrl={highlightedCommentUrl} scrollSeq={scrollSeq} />}
        {tab === 'checks' && <Checks host={pr.host} checks={pr.checks} more={pr.checksMore} />}
      </div>
    </article>
  );
}

/** A count with its icon; the words are for screen readers and the tooltip. */
function Count({ icon, n, words }: { icon: ReactNode; n: number; words: string }) {
  return <span className="inline-flex items-center gap-1" title={`${n} ${words}`}>{icon}<span>{n}</span><span className="sr-only"> {words}</span></span>;
}

function Status({ merge, pr, counts, open, canMerge }: { merge: ReturnType<typeof useMergePullRequest>; pr: PullRequestView; counts: ReturnType<typeof countChecks>; open: number; canMerge: boolean }) {
  const box = 'flex min-h-9 flex-wrap items-center gap-x-3 gap-y-1 rounded-md bg-muted/60 px-3 py-1 text-sm';
  // Here, not in Merge now: a merge that GitHub made from other commits (or into another branch) says so in its
  // answer, and that must still show once the pull request reads as merged and Merge now is gone.
  const mergeProblem = mergeStateFor(merge, pr).problem;
  if (pr.state === 'MERGED') {
    return (
      <div className={box} data-testid="pull-request-status">
        <span className="inline-flex items-center gap-1.5" title={`Merged ${whenText(pr.mergedAt ?? undefined)}`}><GitMerge className="size-4 text-primary" aria-hidden="true" /><span className="sr-only">Merged </span>{whenText(pr.mergedAt ?? undefined) || 'merged'}</span>
        {mergeProblem && <span role="alert" className="min-w-0 flex-1 text-xs text-destructive">{mergeProblem}</span>}
      </div>
    );
  }
  if (pr.state === 'CLOSED') {
    return (
      <div className={box} data-testid="pull-request-status">
        <CircleX className="size-4 text-muted-foreground" aria-hidden="true" />Closed without merging.
        {mergeProblem && <span role="alert" className="min-w-0 flex-1 text-xs text-destructive">{mergeProblem}</span>}
      </div>
    );
  }
  const threads = pr.threads.length;
  const waits = waitsFor(pr, counts);
  const total = pr.checks.length;
  return (
    <div className={box} data-testid="pull-request-status">
      {counts.failed > 0 && <Count icon={<CircleX className="size-4 text-destructive" aria-hidden="true" />} n={counts.failed} words={`of ${total} checks failed`} />}
      {counts.running > 0 && <Count icon={<CircleDashed className="size-4 text-muted-foreground" aria-hidden="true" />} n={counts.running} words={`of ${total} checks running`} />}
      {counts.passed > 0 && <Count icon={<CircleCheck className="size-4 text-success-foreground" aria-hidden="true" />} n={counts.passed} words={`of ${total} checks passed`} />}
      {threads > 0 && (open
        ? <Count icon={<MessageSquareDot className="size-4 text-warning-foreground" aria-hidden="true" />} n={open} words={`of ${threads} comments open`} />
        : pr.threadsMore > 0
          ? <Count icon={<MessageSquare className="size-4 text-muted-foreground" aria-hidden="true" />} n={threads} words={`comments read, none open; ${pr.threadsMore} more on ${hostLabel(pr.host)}`} />
          : <Count icon={<MessageSquare className="size-4 text-muted-foreground" aria-hidden="true" />} n={threads} words={threads === 1 ? 'comment, resolved' : 'comments, all resolved'} />)}
      <span className="min-w-0 flex-1 text-xs text-muted-foreground">{waits}</span>
      {pr.host === 'azure' && <span className="text-xs text-muted-foreground">{[
        pr.draft && 'Draft',
        pr.mergeable === 'MERGEABLE' ? 'Mergeable' : pr.mergeable === 'CONFLICTING' ? 'Conflicting' : 'Mergeability unknown',
        pr.reviewDecision === 'CHANGES_REQUESTED' ? 'Changes requested' : pr.reviewDecision === 'APPROVED' ? 'Approved' : 'Review required',
        pr.mergeState === 'BLOCKED' ? 'Blocked by policy' : 'Policies clear',
      ].filter(Boolean).join(' · ')}</span>}
      <MergeNow pr={pr} merge={merge} canMerge={canMerge} />
    </div>
  );
}

const AZURE_STRATEGY_WORDS = { noFastForward: 'merge commit', squash: 'squash', rebase: 'rebase', rebaseMerge: 'rebase and merge commit' } as const;

/**
 * Merge now: an icon, then one more press to say yes. Not offered for a draft, a pull request with conflicts, archived
 * work or a read-only reference; a merge already running, or why it was refused, still shows then.
 */
export function MergeNow({ pr, merge, canMerge }: { pr: PullRequestView; merge: ReturnType<typeof useMergePullRequest>; canMerge: boolean }) {
  // The confirmation holds what it was asked for. When a refresh brings a new head, base or pull request, it no longer
  // matches and the person is asked again; Yes sends only what was confirmed.
  const [asked, setAsked] = useState<MergeTarget | null>(null);
  const asking = sameMergeTarget(asked, pr);
  const yes = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (asking) yes.current?.focus(); }, [asking]);
  // Azure DevOps: offered only when its merge rules were read, and the confirmation names exactly how it merges.
  // One merge at a time: while another pull request's runs, this one offers none, so its outcome is not lost.
  const { pending, problem } = mergeStateFor(merge, pr);
  const offered = canMerge && !merge.isPending && pr.editable !== false && !pr.draft && pr.mergeable !== 'CONFLICTING' && pr.mergeState !== 'DIRTY'
    && (pr.host !== 'azure' || Boolean(pr.azureStrategy));
  const into = `#${pr.number} into ${pr.base}${pr.host === 'azure' && pr.azureStrategy ? ` by ${AZURE_STRATEGY_WORDS[pr.azureStrategy]}` : ''}`;
  if (pending) return <span role="status" className="inline-flex items-center gap-1.5 text-xs text-muted-foreground"><Spinner role="presentation" aria-hidden="true" className="size-3.5" />Merging {into}</span>;
  const confirming = offered && asking;
  if (!offered && !problem) return null;
  return (
    <span className="inline-flex items-center gap-0.5">
      {problem && !confirming && <span role="alert" className="mr-1 max-w-[28ch] truncate text-xs text-destructive" title={problem}>{problem}</span>}
      {!offered ? null : confirming ? <>
        <span className="mr-1 text-xs text-foreground">Merge {into}?</span>
        <IconButton ref={yes} variant="outline" label={`Yes, merge ${into}`} icon={<Check />} onClick={() => { if (asked) merge.mutate(asked); setAsked(null); }} />
        <IconButton label="Don’t merge" icon={<X />} onClick={() => setAsked(null)} />
      </> : <IconButton variant="outline" label={`Merge ${into}`} icon={<GitMerge />} onClick={() => { merge.reset(); setAsked(mergeTargetOf(pr)); }} />}
    </span>
  );
}

function Code({ pr, file, spot, jumpSeq, scrollSeq, highlightedCommentUrl, onFile, onAsk, onOpenGoToFile }: { pr: PullRequestView; file: string | null; spot: Spot; jumpSeq: number; scrollSeq: number; highlightedCommentUrl: string | null; onFile: (path: string) => void; onAsk?: Ask; onOpenGoToFile?: () => void }) {
  const listed = pr.files.find((f) => f.path === file);
  // A comment can be on a file past the first 100 that GitHub lists: say so, with the comment, rather than show another file.
  const unlisted = file !== null && !listed;
  const unlistedBox = useRef<HTMLElement>(null);
  useEffect(() => {
    if (unlisted && highlightedCommentUrl) unlistedBox.current?.querySelector('[data-highlighted="true"]')?.scrollIntoView({ block: 'center' });
  }, [unlisted, file, highlightedCommentUrl, scrollSeq]);
  const shown = listed ?? pr.files[0];
  const comments = useMemo(() => {
    const by = new Map<string, number>();
    for (const t of pr.threads) by.set(t.path, (by.get(t.path) ?? 0) + 1);
    return by;
  }, [pr.threads]);
  if (!shown) return <p className="text-sm text-muted-foreground">No files changed.</p>;
  return (
    <div className="@container">
    <div className="grid gap-3 @2xl:grid-cols-[minmax(10rem,14rem)_minmax(0,1fr)]">
      <div className="space-y-1 @2xl:max-h-[70vh] @2xl:overflow-y-auto">
        {onOpenGoToFile && (
          <div className="flex items-center justify-end px-1">
            <IconButton label="Go to file (Ctrl+P)" icon={<Search />} onClick={onOpenGoToFile} />
          </div>
        )}
        <ul aria-label="Files" className="space-y-0.5">
          {pr.files.map((f) => {
            const n = comments.get(f.path) ?? 0;
            return (
              <li key={f.path}>
                <button type="button" aria-current={f.path === shown.path ? 'true' : undefined} title={f.path}
                  className={cn('flex min-h-7 w-full items-center gap-2 rounded-md px-2 text-left text-xs', f.path === shown.path ? 'bg-accent text-foreground' : 'text-muted-foreground hover:bg-accent/60 hover:text-foreground')}
                  onClick={() => onFile(f.path)}>
                  <span className="min-w-0 flex-1 truncate">{fileName(f.path)}</span>
                  <span className="shrink-0 font-mono"><span className="text-success-foreground">+{f.additions}</span> <span className="text-destructive">−{f.deletions}</span></span>
                  {n > 0 && <span className="inline-flex shrink-0 items-center gap-0.5" aria-label={plural(n, 'comment')}><MessageSquare className="size-3" aria-hidden="true" />{n}</span>}
                </button>
              </li>
            );
          })}
          {pr.filesMore > 0 && <li className="px-2 text-xs text-muted-foreground">and {pr.filesMore} more on {hostLabel(pr.host)}</li>}
        </ul>
      </div>
      {unlisted ? (
        <section ref={unlistedBox} aria-label={file} className="min-w-0 space-y-2">
          <p className="text-xs"><b className="font-medium text-foreground">{fileName(file)}</b> <span className="text-muted-foreground">{file}</span></p>
          <p className="text-xs text-muted-foreground">{hostLabel(pr.host)} lists only the first {pr.files.length} files of this pull request, and this is not one of them. Its comments:</p>
          {pr.threads.filter((t) => t.path === file).map((t, i) => (
            <Thread key={i} thread={t} highlighted={Boolean(highlightedCommentUrl && t.comments.some((c) => c.url === highlightedCommentUrl))} onAsk={onAsk && (() => onAsk(askAboutText(pr, t)))} />
          ))}
          <a href={pr.host === 'azure' ? pr.url : `${pr.url}/files`} target="_blank" rel="noreferrer" className="inline-flex min-h-6 items-center gap-1 text-xs text-primary underline-offset-4 hover:underline">The files on {hostLabel(pr.host)} <ExternalLink className="size-3" aria-hidden="true" /></a>
        </section>
      ) : <FileDiff host={pr.host} key={shown.path} file={shown} threads={pr.threads.filter((t) => t.path === shown.path)} spot={spot} jumpSeq={jumpSeq} scrollSeq={scrollSeq} highlightedCommentUrl={highlightedCommentUrl} ask={onAsk && ((t) => onAsk(askAboutText(pr, t)))} />}
    </div>
    </div>
  );
}

const onLine = (l: DiffLine, side: 'LEFT' | 'RIGHT', line: number) => side === 'LEFT' ? l.kind !== '+' && l.old === line : l.kind !== '-' && l.new === line;

function FileDiff({ host, file, threads, spot, jumpSeq, scrollSeq, highlightedCommentUrl, ask }: { host?: PullRequestView['host']; file: PullRequestFile; threads: PullRequestThread[]; spot: Spot; jumpSeq: number; scrollSeq: number; highlightedCommentUrl: string | null; ask?: (thread: PullRequestThread) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const tokens = useDiffTokens(file);
  useEffect(() => {
    const outlined = highlightedCommentUrl ? box.current?.querySelector('[data-highlighted="true"]') : null;
    if (spot !== null) {
      // The comment's line can lie past the diff GitHub kept: then go to its thread, drawn below the diff.
      const target = box.current?.querySelector(`[data-${spot.side === 'LEFT' ? 'old' : 'new'}-line="${spot.line}"]`) ?? outlined;
      target?.scrollIntoView({ block: 'center' });
      if (jumpSeq > 0) box.current?.focus({ preventScroll: true });
      return;
    }
    if (outlined) {
      outlined.scrollIntoView({ block: 'center' });
      return;
    }
    if (jumpSeq > 0) {
      box.current?.scrollIntoView({ block: 'start' });
      box.current?.focus({ preventScroll: true });
    }
  }, [spot, jumpSeq, scrollSeq, highlightedCommentUrl]);
  const at = (l: DiffLine) => threads.filter((t) => t.line !== null && onLine(l, t.side, t.line));
  const drawn = new Set<PullRequestThread>();
  const diff = file.diff;
  const lines = diff?.hunks.flatMap((h) => h.lines) ?? [];
  for (const l of lines) for (const t of at(l)) drawn.add(t);
  const elsewhere = threads.filter((t) => !drawn.has(t));
  const isThreadHighlighted = (t: PullRequestThread) =>
    Boolean(highlightedCommentUrl && t.comments.some((c) => c.url === highlightedCommentUrl));
  return (
    <section ref={box} tabIndex={-1} aria-label={file.path} className="min-w-0 space-y-2 outline-none">
      <p className="text-xs"><b className="font-medium text-foreground">{fileName(file.path)}</b> <span className="text-muted-foreground">{file.path}</span>
        {diff?.from && <span className="text-muted-foreground"> · renamed from {diff.from}</span>}</p>
      {elsewhere.length > 0 && (
        <div className="space-y-2">
          <p className="text-xs text-muted-foreground">On code that has changed since, or outside what is shown:</p>
          {elsewhere.map((t, i) => <Thread key={i} thread={t} highlighted={isThreadHighlighted(t)} onAsk={ask && (() => ask(t))} />)}
        </div>
      )}
      {!diff ? <p className="text-xs text-muted-foreground">{hostLabel(host)} sent no diff for this file. Open it on {hostLabel(host)} to see it.</p>
        : diff.binary ? <p className="text-xs text-muted-foreground">A binary file: no lines to show.</p>
          : diff.hunks.map((h, hi) => (
            <div key={hi} className="overflow-hidden rounded-md border border-border">
              {h.header && <p className="truncate bg-muted/60 px-2 py-0.5 font-mono text-xs text-muted-foreground">{h.header}</p>}
              <div className="overflow-x-auto">
                <table className="w-full border-collapse font-mono text-xs">
                  <tbody>
                    {h.lines.map((l, li) => {
                      const here = at(l);
                      return [
                        <tr key={li} data-new-line={l.kind !== '-' ? l.new : undefined} data-old-line={l.kind !== '+' ? l.old : undefined} className={cn(l.kind === '+' && 'bg-success/10', l.kind === '-' && 'bg-destructive/10', spot !== null && onLine(l, spot.side, spot.line) && 'outline outline-1 -outline-offset-1 outline-primary')}>
                          <td className="w-10 select-none pr-1 text-right align-top text-muted-foreground">{l.kind === '-' ? l.old : l.new}</td>
                          <td className="w-3 select-none align-top text-muted-foreground" aria-hidden="true">{l.kind === ' ' ? '' : l.kind === '+' ? '+' : '−'}</td>
                          <td className="whitespace-pre pr-3 text-foreground">{tokens?.[hi]?.[li]?.length && l.text ? tokens[hi][li].map((token, i) => <span key={i} style={{ color: token.colour }}>{token.text}</span>) : l.text || ' '}</td>
                        </tr>,
                        ...here.map((t, ti) => (
                          <tr key={`${li}-c${ti}`}><td colSpan={3} className="bg-background p-2 font-sans"><Thread thread={t} highlighted={isThreadHighlighted(t)} onAsk={ask && (() => ask(t))} /></td></tr>
                        )),
                      ];
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          ))}
      {diff && diff.more > 0 && <p className="text-xs text-muted-foreground">{plural(diff.more, 'more line')} on {hostLabel(host)}.</p>}
    </section>
  );
}

function Thread({ thread, highlighted = false, onGoTo, onAsk }: { thread: PullRequestThread; highlighted?: boolean; onGoTo?: GoTo; onAsk?: () => void }) {
  const [first, ...replies] = thread.comments;
  if (!first) return null;
  const state = thread.resolved
    ? <CircleCheck className="size-3.5 text-success-foreground" role="img" aria-label="Resolved" />
    : <CircleDot className="size-3.5 text-warning-foreground" role="img" aria-label="Open" />;
  return (
    <div
      className={cn('space-y-2 rounded-md border border-border bg-card p-3 text-sm', highlighted && 'ring-2 ring-primary')}
      data-testid="pull-request-thread"
      data-highlighted={highlighted ? 'true' : undefined}
    >
      <Comment comment={first} lead={<span className="inline-flex" title={thread.resolved ? 'Resolved' : 'Open'}>{state}{thread.resolution && <span className="ml-1">{thread.resolution}</span>}</span>} extra={<>
        {onGoTo && <> · <button type="button" className="min-h-6 text-primary underline-offset-4 hover:underline" onClick={() => onGoTo(thread.path, thread.line === null ? null : { line: thread.line, side: thread.side })}>
          {fileName(thread.path)}{thread.line !== null ? ` ${thread.side === 'LEFT' ? 'old line' : 'line'} ${thread.line}` : ''}
        </button></>}
        {thread.outdated && <span className="ml-1 inline-flex align-middle" title="On code that has changed since"><History className="size-3.5" role="img" aria-label="On code that has changed since" /></span>}
      </>} action={onAsk && <IconButton label="Ask in the chat about this comment" icon={<MessageSquareShare />} onClick={onAsk} />} />
      {replies.map((r, i) => <div key={i} className="border-l-2 border-border pl-3"><Comment comment={r} /></div>)}
    </div>
  );
}

/** Bots write long comments: past this many characters, a comment shows its start and a Show all. */
const LONG_COMMENT = 600;

function Comment({ comment, lead, extra, action }: { comment: PullRequestThread['comments'][number]; lead?: ReactNode; extra?: ReactNode; action?: ReactNode }) {
  const long = comment.body.length > LONG_COMMENT;
  const [all, setAll] = useState(false);
  return (
    <div className="space-y-1">
      <div className="flex items-center gap-1.5">
        {lead}
        <p className="min-w-0 flex-1 text-xs text-muted-foreground"><b className="font-medium text-foreground">{comment.author}</b> · {whenText(comment.at)}{extra}</p>
        {long && <IconButton aria-expanded={all} label={all ? 'Show less of this comment' : 'Show all of this comment'} icon={all ? <ChevronUp /> : <ChevronDown />} onClick={() => setAll(!all)} />}
        {action}
      </div>
      <div className={cn('min-w-0 text-sm [&_code]:text-xs', long && !all && 'max-h-40 overflow-hidden [mask-image:linear-gradient(to_bottom,black_70%,transparent)]')}>
        <ChatMarkdown content={comment.body} compact localImagesOnly />
      </div>
    </div>
  );
}

function Comments({ pr, onGoTo, onAsk, highlightedCommentUrl, scrollSeq }: { pr: PullRequestView; onGoTo: GoTo; onAsk?: Ask; highlightedCommentUrl: string | null; scrollSeq: number }) {
  const box = useRef<HTMLDivElement>(null);
  const issueComments = pr.issueComments ?? [];
  useEffect(() => {
    if (!highlightedCommentUrl) return;
    box.current?.querySelector('[data-highlighted="true"]')?.scrollIntoView({ block: 'center' });
  }, [highlightedCommentUrl, scrollSeq]);
  if (pr.threads.length === 0 && pr.reviews.length === 0 && issueComments.length === 0) {
    return <p className="text-sm text-muted-foreground">No comments yet.</p>;
  }
  const threads = [...pr.threads].sort((a, b) => Number(a.resolved) - Number(b.resolved));
  return (
    <div ref={box} className="space-y-3">
      {threads.map((t, i) => (
        <Thread
          key={i}
          thread={t}
          highlighted={Boolean(highlightedCommentUrl && t.comments.some((c) => c.url === highlightedCommentUrl))}
          onGoTo={t.path ? onGoTo : undefined}
          onAsk={onAsk && (() => onAsk(askAboutText(pr, t)))}
        />
      ))}
      {pr.threadsMore > 0 && <p className="text-xs text-muted-foreground">and {pr.threadsMore} more on {hostLabel(pr.host)}</p>}
      {issueComments.length > 0 && <h3 className="pt-2 text-xs font-medium text-muted-foreground">Conversation</h3>}
      {issueComments.map((c, i) => {
        const highlighted = Boolean(highlightedCommentUrl && c.url === highlightedCommentUrl);
        return (
          <div
            key={c.url || i}
            className={cn('rounded-md border border-border bg-card p-3 text-sm', highlighted && 'ring-2 ring-primary')}
            data-highlighted={highlighted ? 'true' : undefined}
          >
            <Comment comment={c} />
          </div>
        );
      })}
      {pr.reviews.length > 0 && <h3 className="pt-2 text-xs font-medium text-muted-foreground">Reviews</h3>}
      {[...pr.reviews].reverse().map((r, i) => {
        const highlighted = Boolean(highlightedCommentUrl && r.url === highlightedCommentUrl);
        return (
          <details
            key={r.url || i}
            className={cn('rounded-md border border-border bg-card p-3 text-sm', highlighted && 'ring-2 ring-primary')}
            data-highlighted={highlighted ? 'true' : undefined}
            open={highlighted || i === 0}
          >
            <summary className="min-h-6 cursor-pointer text-xs text-muted-foreground"><b className="font-medium text-foreground">{r.author}</b> · {whenText(r.at)}{r.state === 'changes_requested' ? ' · asked for changes' : r.state === 'approved' ? ' · approved' : ''}</summary>
            <div className="mt-2"><ChatMarkdown content={r.body} compact localImagesOnly /></div>
          </details>
        );
      })}
    </div>
  );
}

const CHECK_ICON: Record<CheckState, ReactNode> = {
  success: <CircleCheck className="size-3.5 text-success-foreground" aria-label="Passed" />,
  neutral: <CircleCheck className="size-3.5 text-muted-foreground" aria-label="Neutral" />,
  failure: <CircleX className="size-3.5 text-destructive" aria-label="Failed" />,
  pending: <CircleDashed className="size-3.5 text-muted-foreground" aria-label="Running" />,
  skipped: <CircleMinus className="size-3.5 text-muted-foreground" aria-label="Skipped" />,
  cancelled: <CircleMinus className="size-3.5 text-muted-foreground" aria-label="Cancelled" />,
};

function Checks({ host, checks, more }: { host?: PullRequestView['host']; checks: PullRequestCheck[]; more: number }) {
  if (checks.length === 0) return <p className="text-sm text-muted-foreground">No checks ran on the last commit.</p>;
  const groups = new Map<string, PullRequestCheck[]>();
  for (const c of checks) groups.set(c.group, [...(groups.get(c.group) ?? []), c]);
  const order = (c: PullRequestCheck) => ['failure', 'pending', 'success', 'neutral', 'cancelled', 'skipped'].indexOf(c.state);
  return (
    <div className="space-y-3">
      {[...groups].map(([group, list]) => (
        <section key={group} aria-label={group}>
          <h3 className="text-xs font-medium text-foreground">{group}</h3>
          <ul className="mt-1 space-y-0.5">
            {[...list].sort((a, b) => order(a) - order(b)).map((c, i) => (
              <li key={i} className="flex min-h-6 items-center gap-2 text-xs">
                {CHECK_ICON[c.state]}
                {c.url ? <a href={c.url} target="_blank" rel="noreferrer" className="min-w-0 truncate text-foreground underline-offset-4 hover:underline">{c.name}</a>
                  : <span className="min-w-0 truncate text-foreground">{c.name}</span>}
              </li>
            ))}
          </ul>
        </section>
      ))}
      {more > 0 && <p className="text-xs text-muted-foreground">and {more} more on {hostLabel(host)}</p>}
    </div>
  );
}
