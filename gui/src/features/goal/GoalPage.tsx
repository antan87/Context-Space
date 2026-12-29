import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { ArrowUpRight, ChevronDown, Circle, CircleCheck, CircleDot } from 'lucide-react';
import type { PlanStepActorsResponse, StepActorInfo } from '../../../../src/shared/goal.js';
import { InlinePlanMarkdown } from '../../components/InlinePlanMarkdown.js';
import { Button, needsSurface } from '../../design/index.js';
import { apiFetch } from '../../lib/api/client.js';
import { useEventBusConnected } from '../../lib/api/useAppEventBus.js';
import { plainText } from '../../lib/plainText.js';
import { usePageVisible } from '../../lib/usePageVisible.js';
import { cn } from '../../lib/utils.js';
import { goalArea } from '../board/roads/goalArea.js';
import { AnswerBox } from '../plan/AnswerBox.js';
import { focusOf } from '../plan/focus.js';
import { planFileKey, stepsDone, useAnswerDecision, usePlanFile, type PlanFileDecision, type PlanFileView } from '../plan/planFile.js';
import { questionWhy, suggestedAnswers, whoName } from '../plan/planView.js';
import { useFeedConnected } from '../progress/useScreenFeed.js';
import { boardPlacePath } from '../workspace-shell/workspacePlaces.js';
import { AgentMessages } from './AgentMessages.js';
import { WorkspaceChanges } from './WorkspaceChanges.js';

export function GoalPage({ workspaceId }: { workspaceId: string }) {
  const visible = usePageVisible();
  useFeedConnected(workspaceId, visible);
  const plan = usePlanFile(workspaceId);
  return (
    <div className="@container/goal mx-auto max-w-3xl space-y-7 text-sm [overflow-wrap:anywhere]">
      {plan.isPending && <p role="status">Loading goals…</p>}
      {plan.isError && <p role="alert">Could not refresh the plan. <Button variant="outline" size="sm" onClick={() => void plan.refetch()}>Retry</Button></p>}
      {plan.data && <GoalPlan key={plan.data.dbId} workspace={workspaceId} plan={plan.data} />}
      <WorkspaceChanges workspace={workspaceId} />
      <AgentMessages workspace={workspaceId} />
    </div>
  );
}

function GoalPlan({ workspace, plan }: { workspace: string; plan: PlanFileView }) {
  const [params, setParams] = useSearchParams();
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const busConnected = useEventBusConnected();
  const actors = useQuery({
    // The same invalidation as the live plan, including changes to who is working now.
    queryKey: [...planFileKey(workspace), 'actors'],
    queryFn: ({ signal }) => apiFetch<PlanStepActorsResponse>(`/api/workspace/${encodeURIComponent(workspace)}/plan/actors`, { signal }),
    refetchInterval: busConnected ? 60_000 : 30_000,
    retry: 1,
  });
  const goals = [...plan.checkpoints];
  if (plan.steps.length || plan.decisions.length) {
    goals.push({ key: '', title: goals.length ? 'Other work' : plan.title || 'Plan', steps: plan.steps, decisions: plan.decisions,
      done: [...plan.steps, ...plan.decisions].every(item => item.done) });
  }
  const questions = (goal: typeof goals[number]) => goal.decisions.filter(item => !item.done && plan.waiting.includes(item.key));
  const focus = focusOf(plan);
  const current = focus && (focus.checkpoint?.key ?? '');
  const preferred = goals.find(item => questions(item).length)
    ?? goals.find(item => item.key === current)
    ?? goals[0];
  // A refresh or a saved answer must not take the reader to a different goal.
  const [initial] = useState(preferred?.key);
  const selected = params.get('goal') ?? initial;
  const goal = goals.find(item => item.key === selected) ?? preferred;
  if (!goal) return <div className="space-y-2">
    <h2 className="text-xl font-semibold">No goals yet</h2>
    <p>Add a checkpoint to your <Link className="text-primary underline" to={boardPlacePath(workspace)}>Plan</Link> to track it here.</p>
  </div>;

  const { done, total } = stepsDone(goal);
  const waiting = questions(goal);
  const elsewhere = goals.find(item => item !== goal && questions(item).length);
  const otherQuestions = plan.waiting.length - waiting.length;
  return <>
    <header className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        {goals.length > 1 && <label className="relative flex min-h-8 items-center gap-1 rounded-md border bg-card px-2 font-medium hover:bg-accent focus-within:ring-2 focus-within:ring-ring">
          Goal {goals.indexOf(goal) + 1} of {goals.length} <ChevronDown size={14} aria-hidden />
          <select aria-label="Switch goal" value={goal.key} onChange={event => setParams({ goal: event.target.value })}
            className="absolute inset-0 w-full cursor-pointer opacity-0">
            {goals.map(item => <option key={item.key} value={item.key}>
              {questions(item).length ? 'Waits for you · ' : item.done ? 'Done · ' : item.key === current && focus?.source === 'set' ? 'Now · ' : ''}{plainText(item.title)}
            </option>)}
          </select>
        </label>}
        <Link className="inline-flex min-h-7 items-center gap-1 text-primary hover:underline" to={boardPlacePath(workspace, goalArea(goal.key))}>
          View in Plan <ArrowUpRight size={14} aria-hidden />
        </Link>
      </div>
      <h2 className="text-xl font-semibold tracking-tight text-balance @min-[32rem]/goal:text-2xl">{plainText(goal.title)}</h2>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        {goal.done && <span className="font-medium text-state-done">Goal complete</span>}
        {total > 0 && <>
          <div aria-hidden className="h-1.5 w-24 overflow-hidden rounded-full bg-border">
            <div className="h-full rounded-full bg-state-done" style={{ width: `${100 * done / total}%` }} />
          </div>
          <span>{done} of {total} {total === 1 ? 'step' : 'steps'} done</span>
        </>}
        {elsewhere && otherQuestions > 0 && <button type="button" className="min-h-6 text-xs text-state-needs hover:underline"
          onClick={() => setParams({ goal: elsewhere.key })}>
          {otherQuestions} {otherQuestions === 1 ? 'question' : 'questions'} elsewhere in the plan
        </button>}
      </div>
    </header>
    {waiting.map((item, index) => <GoalQuestion key={item.key} workspace={workspace} item={item} dbId={plan.dbId}
      folded={index > 0} value={drafts[item.key] ?? ''} onChange={value => setDrafts(old => ({ ...old, [item.key]: value }))} />)}
    <section>
      <h3 className="mb-2 font-semibold">Steps</h3>
      {actors.isError && <p role="alert" className="mb-2 text-xs">Could not refresh who worked on these steps. <Button variant="outline" size="xs" onClick={() => void actors.refetch()}>Retry</Button></p>}
      {!total && <p className="text-muted-foreground">No steps yet.</p>}
      {total > 0 && (
        <ol className="divide-y border-y">
          {goal.steps.map(step => {
            const info = actors.data?.steps[step.key];
            const working = !step.done && !!info?.agents?.length;
            const Icon = step.done ? CircleCheck : working ? CircleDot : Circle;
            return <li key={step.key} className={cn('flex items-start gap-2 py-2', step.parent && 'pl-6')}>
              <Icon aria-hidden className={cn('mt-0.5 size-4 shrink-0', step.done ? 'text-state-done' : working ? 'text-primary' : 'text-muted-foreground')} />
              <div className="grid min-w-0 flex-1 items-baseline gap-x-4 @min-[30rem]/goal:grid-cols-[1fr_auto]">
                <span><InlinePlanMarkdown content={step.text} /></span>
                <span className={cn('text-xs @min-[30rem]/goal:max-w-48', working ? 'text-primary' : 'text-muted-foreground')}>
                  {stepStatus(step.done, info)}
                </span>
              </div>
            </li>;
          })}
        </ol>
      )}
    </section>
  </>;
}

function stepStatus(done: boolean, info?: StepActorInfo) {
  if (done) {
    if (!info?.doneBy) return 'Done';
    if (info.doneBy === 'user') return 'Done by you';
    if (info.doneBy === 'ai') return 'Done by AI';
    return `Done by ${whoName(info.doneBy)}`;
  }
  if (!info?.agents?.length) return 'To do';
  return `Working · ${info.agents.map(whoName).join(', ')}`;
}

function GoalQuestion({ workspace, item, dbId, folded, value, onChange }: {
  workspace: string; item: PlanFileDecision; dbId?: string; folded: boolean; value: string; onChange: (value: string) => void;
}) {
  const save = useAnswerDecision(workspace);
  const why = questionWhy(item.detail);
  const detail = suggestedAnswers(item.detail).length ? item.detail : item.suggested.length ? `Suggested answers: ${item.suggested.join(' · ')}` : undefined;
  const content = <>
    {why && <p className="whitespace-pre-wrap text-muted-foreground">{why}</p>}
    <AnswerBox question={item.question} detail={detail} busy={save.isPending} error={save.error?.message}
      value={value} onValueChange={onChange} onAnswer={answer => save.mutateAsync({
        key: item.key, expected: item.question, rev: item.rev, dbId, answer, optimistic: false,
      }).then(() => true, () => false)} />
  </>;
  const title = <InlinePlanMarkdown content={item.question} />;
  return <section className={cn(needsSurface(), 'space-y-3 p-4')}>
    <h3 className="text-xs font-medium text-state-needs">Waits for you</h3>
    {folded ? <details className="space-y-3"><summary className="cursor-pointer font-semibold">{title}</summary>{content}</details>
      : <><p className="text-base font-semibold">{title}</p>{content}</>}
  </section>;
}
