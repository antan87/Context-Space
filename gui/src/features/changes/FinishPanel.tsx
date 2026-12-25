/**
 * Guided finish: verification evidence → preview of remote effects → commit,
 * push and PR links per repository → cleanup readiness. Finish opens after the
 * preview and sends what it showed: a repository that changed since is refused,
 * with nothing done in any of them. Multi-repository Git
 * effects are not atomic, so a partial run is shown as partial, recorded, and
 * resumed by finishing again; nothing already done is repeated.
 */
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Flag } from 'lucide-react';

import type { Feature, FinishRepoReport as RepoFinishReport, FinishReport } from '../../types.js';
import { Button } from '../../components/ui/button.js';
import { Checkbox } from '../../components/ui/checkbox.js';
import { Input } from '../../components/ui/input.js';
import { Spinner } from '../../components/ui/spinner.js';
import { StatusBadge } from '../../components/ui/status-badge.js';
import { Textarea } from '../../components/ui/textarea.js';
import { apiFetch } from '../../lib/api/client.js';
import { invalidateDeliveryState, useLastFinish, useProgression, useWorkspaceRepositories } from './deliveryRequests.js';
import { remoteLabel, submitFinish } from './deliveryApi.js';
import { PlanFinishList } from '../plan/PlanFinishList.js';
import { useFinishDraft } from './finishDraftStore.js';

const MIN_REASON = 8;

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** What finishing would do in one repository, in words. */
function plannedWork(repo: RepoFinishReport): string {
  if (repo.skipped) return `skipped — ${repo.skipped}`;
  const base = repo.baseBranch ? ` into ${repo.baseBranch}` : '';
  return [
    repo.wouldCommit ? `commit${repo.changedFiles ? ` ${count(repo.changedFiles, 'file')}` : ''} on ${repo.branch}` : null,
    repo.wouldPush ? `push ${repo.branch} → ${(repo.pushUrls ?? [repo.remoteUrl]).map(remoteLabel).join(' and ')}` : null,
    repo.prError ? `cannot tell whether there is a pull request — ${repo.prError}` : null,
    repo.wouldOpenPr ? `open a pull request${base}` : repo.prUrl || repo.prError ? null : repo.compareUrl ? 'PR link' : null,
    repo.error ?? null,
  ].filter(Boolean).join('; ') || 'nothing to do';
}

function doneWork(repo: Pick<RepoFinishReport, 'committed' | 'commitHash' | 'pushed' | 'pushUnknown' | 'error' | 'prError' | 'skipped'>): string {
  if (repo.skipped) return `skipped — ${repo.skipped}`;
  return [
    repo.committed ? `committed ${repo.commitHash ?? ''}`.trim() : null,
    repo.pushed ? 'pushed' : null,
    repo.pushUnknown ? `not known — ${repo.error}` : repo.error ? `failed — ${repo.error}` : null,
    repo.prError ? `no pull request — ${repo.prError}` : null,
  ].filter(Boolean).join(', ') || 'nothing to do';
}

interface Props {
  ws: Feature;
  onClose: () => void;
  onGitChanged: () => void;
}

export function FinishPanel({ ws, onClose, onGitChanged }: Props) {
  const wsId = ws.branchName;
  const queryClient = useQueryClient();
  const progression = useProgression(wsId);
  const lastFinish = useLastFinish(wsId);
  const repositories = useWorkspaceRepositories(wsId);
  // What is typed lives in a store per workspace, so it outlasts the form (it closes when a file or another mode of the Code window is shown).
  const [draft, patchDraft] = useFinishDraft(wsId);
  const { message, createPrs, overriding, reason } = draft;
  const setMessage = (value: string) => patchDraft({ message: value });
  const setCreatePrs = (value: boolean) => patchDraft({ createPrs: value });
  const setOverriding = (value: boolean) => patchDraft({ overriding: value });
  const setReason = (value: string) => patchDraft({ reason: value });
  const [busy, setBusy] = useState<null | 'verify' | 'preview' | 'finish'>(null);
  const [error, setError] = useState<string | null>(null);
  const [lookedAt, setPreview] = useState<(FinishReport & { withPrs: boolean; withMessage: boolean }) | null>(null);
  const [result, setResult] = useState<FinishReport | null>(null);

  const policy = progression.data;
  const needsMessage = (repositories.data ?? []).some((r) => r.editable && r.onExpectedBranch && r.dirty);
  const interrupted = lastFinish.data && (lastFinish.data.status === 'partial' || lastFinish.data.status === 'running')
    ? lastFinish.data
    : null;
  const overrideReady = overriding && reason.trim().length >= MIN_REASON;
  // A preview for another choice about pull requests, or made before there was a commit message, shows other work than Finish would do.
  const hasMessage = message.trim().length > 0;
  const preview = lookedAt?.withPrs === createPrs && lookedAt.withMessage === hasMessage ? lookedAt : null;
  const reviewed = Object.fromEntries((preview?.repos ?? []).flatMap((repo) => (repo.reviewed ? [[repo.name, repo.reviewed]] : [])));
  const canPreview = Boolean(policy) && (policy!.ready || overrideReady) && (!needsMessage || hasMessage);

  const refresh = async () => {
    onGitChanged();
    await invalidateDeliveryState(queryClient, wsId);
  };

  const verify = async () => {
    setBusy('verify');
    setError(null);
    try {
      await apiFetch(`/api/workspace/${encodeURIComponent(wsId)}/verify`, { method: 'POST', body: JSON.stringify({ allowDirty: true }) });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
      await refresh();
    }
  };

  const run = async (dryRun: boolean) => {
    setBusy(dryRun ? 'preview' : 'finish');
    setError(null);
    const outcome = await submitFinish(wsId, {
      message: message.trim() || undefined,
      createPrs,
      overrideReason: !policy?.ready && overriding ? reason.trim() : undefined,
      dryRun,
      ...(dryRun ? {} : { reviewed }),
    });
    setBusy(null);
    if (!outcome.ok) {
      setError(outcome.error);
      if (!dryRun) await refresh();
      return;
    }
    if (dryRun) {
      setPreview({ ...outcome.data, withPrs: createPrs, withMessage: hasMessage });
      setResult(null);
      return;
    }
    setResult(outcome.data);
    setPreview(null);
    // What was typed is spent only by a finish that went through: a refused finish (blocked) or one where a repository failed
    // ("Finish again to retry what failed") keeps the message, the "Finish anyway" tick and its reason for the next try.
    if (!outcome.data.blocked && outcome.data.repos.every((repo) => !repo.error && !repo.prError)) patchDraft({ message: '', overriding: false, reason: '' });
    await refresh();
  };

  return (
    <section aria-labelledby="finish-title" className="relative mb-6 rounded-xl border border-border bg-card p-5 shadow-sm animate-rise">
      <h5 id="finish-title" className="mb-3 flex items-center gap-1.5 text-xs font-bold text-foreground">
        <Flag size={13} className="text-primary" /> Finish work
      </h5>

      {error && (
        <div role="alert" className="mb-3 rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-xs text-destructive-foreground">{error}</div>
      )}

      {interrupted && !result && (
        <div role="status" className="mb-3 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-xs" data-testid="finish-resume">
          <p className="font-semibold">The last finish {interrupted.status === 'running' ? 'stopped before it completed' : 'did not complete'}.</p>
          <ul className="mt-1 space-y-0.5 font-mono text-[11px]">
            {interrupted.repos.map((r) => (
              <li key={r.name}>
                {r.name}: {doneWork(r)}
              </li>
            ))}
          </ul>
          <p className="mt-1">Finishing again resumes from here; what is already done is not repeated.</p>
        </div>
      )}

      <h6 className="mb-1.5 text-[11px] font-semibold text-muted-foreground">Open in the plan</h6>
      <PlanFinishList plan={policy?.plan} />

      <h6 className="mb-1.5 text-[11px] font-semibold text-muted-foreground">1. Verification evidence</h6>
      {progression.isLoading ? <Spinner className="size-4" /> : progression.isError ? (
        <p role="alert" className="text-xs text-destructive-foreground">Could not read verification state. <Button variant="outline" size="xs" onClick={() => progression.refetch()}>Retry</Button></p>
      ) : (
        <ul className="mb-3 space-y-1 text-xs" data-testid="finish-evidence">
          {policy!.repos.length === 0 && <li className="text-muted-foreground">No editable repositories. Prepare a reference repository for editing first.</li>}
          {policy!.repos.map((repo) => (
            <li key={repo.name} className="flex items-start gap-2">
              <StatusBadge tone={repo.ready ? 'success' : repo.state === 'failed' || repo.state === 'timed-out' || repo.state === 'unreadable' ? 'danger' : 'warning'}>
                {repo.state}
              </StatusBadge>
              <span>{repo.detail}</span>
            </li>
          ))}
        </ul>
      )}
      {policy && !policy.ready && (
        <div className="mb-3 space-y-2">
          {policy.repos.some((repo) => !repo.ready) && <Button variant="outline" size="sm" onClick={() => void verify()} disabled={busy !== null}>
            {busy === 'verify' ? <Spinner className="size-3" /> : null} Run verification
          </Button>}
          <label className="flex items-center gap-2 text-xs">
            <Checkbox checked={overriding} onCheckedChange={(checked) => setOverriding(Boolean(checked))} aria-label="Finish anyway, with a reason" />
            Finish anyway, with a reason
          </label>
          {overriding && (
            <>
              <label className="block text-[11px] text-muted-foreground" htmlFor="finish-override-reason">
                Why is finishing anyway acceptable? This reason is recorded with the finish.
              </label>
              <Textarea id="finish-override-reason" className="text-xs" value={reason} onChange={(e) => setReason(e.target.value)} />
            </>
          )}
        </div>
      )}

      <h6 className="mb-1.5 text-[11px] font-semibold text-muted-foreground">2. Commit, push and pull requests</h6>
      {needsMessage && (
        <>
          <label className="mb-1 block text-[11px] text-muted-foreground" htmlFor="finish-message">Commit message for remaining changes</label>
          <Input id="finish-message" className="mb-2 font-mono text-xs" value={message} onChange={(e) => setMessage(e.target.value)} />
        </>
      )}
      <label className="mb-3 flex items-center gap-2 text-xs">
        <Checkbox checked={createPrs} onCheckedChange={(checked) => setCreatePrs(Boolean(checked))} aria-label="Create pull requests" />
        Create pull requests when the GitHub CLI is signed in (otherwise show compare links)
      </label>

      {preview && (
        <ul className="mb-3 space-y-1 font-mono text-[11px]" data-testid="finish-preview" aria-label="Finish preview">
          {preview.repos.map((r) => (
            <li key={r.name}>
              {r.name}{r.headSha ? ` at ${r.headSha.slice(0, 7)}` : ''}: {plannedWork(r)}
              {r.prUrl && <> · <a className="underline" href={r.prUrl} target="_blank" rel="noreferrer">pull request</a></>}
              {r.baseMoved && (
                <span className="block pl-3 text-muted-foreground">
                  {r.baseBranch} has {count(r.baseMoved.commits, 'commit')} that this branch does not have
                  {!r.baseMoved.files ? '. Whether they change the same files cannot be told here' : r.baseMoved.files.length > 0 && `, and changed ${r.baseMoved.files.length > 3
                    ? `${count(r.baseMoved.files.length, 'file')} that you changed too` : `${r.baseMoved.files.join(', ')} too`}`}
                </span>
              )}
              {r.baseUnread && (
                <span className="block pl-3 text-muted-foreground">
                  The remote gave no answer about {r.baseBranch}, so it may have newer commits
                </span>
              )}
            </li>
          ))}
        </ul>
      )}

      {result && (
        <div className="mb-3 space-y-1 text-xs" aria-live="polite" data-testid="finish-result">
          {result.changedSince?.length ? (
            <p role="alert" className="text-destructive-foreground">
              {result.changedSince.join(' and ')} changed after you looked, so nothing was committed or pushed anywhere. Preview again to see what is there now.
            </p>
          ) : result.blocked ? (
            <p role="alert" className="text-destructive-foreground">Finish refused, nothing changed: {result.policy.blockers.join(' ')}</p>
          ) : (
            <>
              {result.override && <p className="text-amber-700">Finished anyway. Recorded reason: {result.override.reason}</p>}
              {result.repos.map((r) => (
                <p key={r.name} className="font-mono text-[11px]">
                  {r.name}: {doneWork(r)}
                  {(r.prUrl || r.compareUrl) && (
                    <> · <a className="underline" href={r.prUrl ?? r.compareUrl} target="_blank" rel="noreferrer">{r.prUrl ? 'pull request' : 'open a pull request'}</a></>
                  )}
                </p>
              ))}
              <p className={result.safeToCleanup ? 'text-success-foreground' : 'text-muted-foreground'}>
                {result.repos.some((r) => r.prError) ? 'Finish again to retry the pull request.' : result.safeToCleanup
                  ? 'Everything is committed and pushed. Remove the workspace with `ctxspace finish --cleanup` when you are done.'
                  : 'Cleanup is unavailable until every editable repository is committed and pushed. Finish again to retry what failed.'}
              </p>
            </>
          )}
        </div>
      )}

      <div className="flex flex-wrap justify-end gap-2.5">
        <Button variant="outline" size="sm" onClick={onClose} disabled={busy !== null}>Close</Button>
        <Button variant={preview ? 'outline' : 'default'} size="sm" onClick={() => void run(true)} disabled={busy !== null || !canPreview}>
          {busy === 'preview' ? <Spinner className="size-3" /> : null} Preview
        </Button>
        <Button variant={preview ? 'default' : 'outline'} size="sm" onClick={() => void run(false)} disabled={busy !== null || !canPreview || !preview}
          title={preview ? undefined : 'Preview first: Finish sends what the preview shows'}>
          {busy === 'finish' ? <Spinner className="size-3" /> : null}
          {interrupted ? 'Resume finish' : 'Finish'}
        </Button>
      </div>
    </section>
  );
}
