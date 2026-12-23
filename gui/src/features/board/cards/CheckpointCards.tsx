/**
 * A checkpoint of the plan with its steps, and the frame around a group of cards.
 */

import { useContext, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import type { NodeProps } from '@xyflow/react';
import { ChevronDown, ChevronUp, Plus } from 'lucide-react';
import { InlinePlanMarkdown } from '../../../components/InlinePlanMarkdown.js';
import { cn } from '../../../lib/utils.js';
import { useAnswerDecision, useChangePlanFile, type AnswerOptions } from '../../plan/planFile.js';
import { plainText } from '../../../lib/plainText.js';
import { BoardActionsContext } from '../boardActions.js';
import { stepsText, waitingText } from '../areas/words.js';
import { BOARD_SIZE, moreText, type CheckpointData, type CheckpointNode, type LaneNode } from '../boardLayout.js';
import { Badge, Button, Input, StepCheck } from '../../../design/index.js';
import { Anchors } from './cardParts.js';
import { summaryLabel } from '../summaryLabel.js';
import { CheckpointCheckFooter } from './CheckpointCheckFooter.js';
import { WaitingDecisionCard, WaitingFrame } from './DecisionCards.js';

/** The ref for a group's button, which puts the keyboard on it when it takes the place of the one that was pressed (BoardActions.keepFocus). */
function useKeepFocus(id: string) {
  const actions = useContext(BoardActionsContext);
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (ref.current) actions?.keepFocus(id, ref.current); }, [actions, id]);
  return ref;
}

/**
 * A group folded into one summary, which is one button: a press anywhere on it opens the group where it stands. It is not
 * a place to start moving the view from, so a press on it is only a press.
 */
function FoldedGroup({ id, label, className, children }: { id: string; label: string; className: string; children: ReactNode }) {
  const actions = useContext(BoardActionsContext);
  const ref = useKeepFocus(id);
  return <div className="relative h-full w-full">
    <Anchors />
    <button
      ref={ref} type="button" data-fold aria-label={label} aria-expanded="false" disabled={!actions} onClick={() => actions?.toggleGroup(id, true)}
      className={cn('board-fold nodrag nopan relative flex h-full w-full flex-col overflow-hidden px-3 pt-3 text-left shadow-xs', className)}
    >
      {children}
      <ChevronDown aria-hidden="true" className="absolute right-2.5 top-3 size-4 text-muted-foreground" />
    </button>
  </div>;
}

/** The button in the header of an open group that folds it again. */
function FoldButton({ id, title }: { id: string; title: string }) {
  const actions = useContext(BoardActionsContext);
  const ref = useKeepFocus(id);
  return <Button
    ref={ref} type="button" size="icon-xs" variant="ghost" data-fold className="nodrag nopan absolute right-1.5 top-1.5"
    aria-label={`Fold ${title}`} aria-expanded="true" title="Fold" disabled={!actions} onClick={() => actions?.toggleGroup(id, false)}
  ><ChevronUp aria-hidden="true" /></Button>;
}

/** The title of a lane: what its cards are, and what it leaves out. Its cards are separate nodes drawn over it. Folded, it is one summary of them. */
export function BoardLane({ id, data }: NodeProps<LaneNode>) {
  const group = data.group;
  if (group && !group.open) {
    return <FoldedGroup id={id} className="rounded-2xl border border-dashed border-border bg-muted/40 text-foreground hover:bg-muted/70"
      label={summaryLabel([data.title, group.summary.headline, group.summary.byline ? `latest: ${group.summary.detail} by ${group.summary.byline}` : group.summary.detail, group.summary.warning?.toLowerCase()])}>
      <span className="block w-full truncate pr-6 text-sm font-semibold leading-5" title={data.title}>{data.title}</span>
      <span className="block w-full truncate text-xs leading-4 text-muted-foreground">{group.summary.headline}</span>
      {group.summary.detail && <span className="mt-1 block w-full truncate text-xs leading-4 text-foreground" title={group.summary.detail}>{group.summary.detail}</span>}
      {group.summary.byline && <span className="block w-full truncate text-xs leading-4 text-muted-foreground">{group.summary.byline}</span>}
      {group.summary.warning && <span className="block w-full truncate text-xs leading-4 text-destructive-foreground">{group.summary.warning}</span>}
    </FoldedGroup>;
  }
  return <div className="relative flex h-full w-full flex-col rounded-2xl border border-dashed border-border bg-muted/40">
    <div className="px-4 pt-3" style={{ height: BOARD_SIZE.laneHeader }}>
      <h2 className={cn('truncate text-sm font-semibold leading-5 text-foreground', group && 'pr-6')} title={data.title}>{data.title}</h2>
      <p className="truncate text-xs leading-4 text-muted-foreground">{data.caption}</p>
    </div>
    {group && group.collapsible !== false && <FoldButton id={id} title={data.title} />}
    {data.note && <p className="line-clamp-2 px-4 text-xs leading-5 text-destructive-foreground" style={{ height: BOARD_SIZE.laneNote }}>{data.note}</p>}
    {data.more > 0 && <p className="mt-auto flex items-center px-4 text-xs text-muted-foreground" style={{ height: BOARD_SIZE.laneMore }}>
      {moreText(data.more, data.moreAtLeast)}
    </p>}
  </div>;
}

/** What a frame says in its header, open or folded: whether it is done, how far its steps are, what waits, and a bar. */
function FrameFacts({ data }: { data: CheckpointData }) {
  const waiting = data.waiting.length + data.moreWaiting;
  const progress = data.stepsTotal ? (data.stepsDone / data.stepsTotal) * 100 : 0;
  return <>
    <div className="mt-1.5 flex h-5 items-center gap-1.5 whitespace-nowrap text-xs text-muted-foreground">
      {data.kind === 'checkpoint' && <Badge className="sm:text-[12.5px]" variant={data.done ? 'success' : 'outline'}>{data.done ? 'Done' : 'Not done'}</Badge>}
      <span>{stepsText(data)}</span>
      {waiting > 0 && <Badge variant="info">{waitingText(waiting)}</Badge>}
    </div>
    <div aria-hidden="true" className="mt-2 h-1 overflow-hidden rounded-full bg-muted">
      <div className="h-full rounded-full bg-success" style={{ width: `${progress}%` }} />
    </div>
  </>;
}

/** What the plan's own frame says it holds. */
const planSubtitle = (data: CheckpointData, open: boolean) =>
  open ? 'Steps and decisions outside the checkpoints'
    : data.stepsTotal ? stepsText(data) : 'Decisions outside the checkpoints';

export function AddStepInline({
  checkpointKey,
  workspaceId,
  defaultOpen = false,
}: {
  checkpointKey?: string;
  workspaceId?: string;
  defaultOpen?: boolean;
}) {
  const actions = useContext(BoardActionsContext);
  const [open, setOpen] = useState(defaultOpen);
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const submittingRef = useRef(false);
  const changePlan = useChangePlanFile(workspaceId ?? '');
  const busy = changePlan.isPending;

  if (actions?.readOnly) return null;

  if (!open) {
    return (
      <div className="pt-0.5 pb-1">
        <button
          type="button"
          data-testid={`checkpoint-add-step-trigger${checkpointKey ? `-${checkpointKey}` : ''}`}
          aria-label="Add a step"
          onClick={(e) => {
            e.stopPropagation();
            changePlan.beginAdd();
            setOpen(true);
            setError(null);
          }}
          className="nodrag nopan inline-flex min-h-[24px] items-center gap-1 rounded px-1.5 py-0.5 text-[12.5px] text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 cursor-pointer"
        >
          <Plus aria-hidden="true" className="size-3.5 shrink-0" />
          <span>Add step</span>
        </button>
      </div>
    );
  }

  const submit = async () => {
    const step = text.trim();
    if (!step || busy || submittingRef.current) return;
    if (!workspaceId) {
      setError('No workspace selected.');
      return;
    }
    submittingRef.current = true;
    setError(null);
    try {
      if (actions?.addStep) {
        // The page around the card owns the write (the design page's is inert).
        if (!(await actions.addStep({ step, ...(checkpointKey ? { checkpoint: checkpointKey } : {}) }))) throw new Error('Could not add step.');
      } else {
        await changePlan.mutateAsync({
          type: 'add',
          step,
          ...(checkpointKey ? { checkpoint: checkpointKey } : {}),
        });
      }
      setText('');
      setOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not add step.');
    } finally {
      submittingRef.current = false;
    }
  };

  return (
    <form
      data-testid={`checkpoint-add-step-form${checkpointKey ? `-${checkpointKey}` : ''}`}
      className="nodrag nopan pt-1 pb-1 space-y-1.5"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
      onClick={(e) => e.stopPropagation()}
    >
      <div className="flex items-center gap-1.5">
        <Input
          autoFocus
          data-testid="checkpoint-add-step-input"
          aria-label="The new step"
          placeholder="What needs doing…"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.preventDefault();
              changePlan.reset();
              setOpen(false);
              setText('');
              setError(null);
            }
          }}
          className="min-h-[28px] h-7 flex-1 text-[12.5px] px-2 py-1"
        />
        <Button
          size="xs"
          type="submit"
          data-testid="checkpoint-add-step-submit"
          disabled={busy || !text.trim()}
          className="min-h-[24px] text-[12.5px] px-2.5 py-0.5 cursor-pointer"
        >
          {busy ? 'Adding…' : 'Add'}
        </Button>
        <Button
          size="xs"
          type="button"
          variant="ghost"
          data-testid="checkpoint-add-step-cancel"
          onClick={() => {
            changePlan.reset();
            setOpen(false);
            setText('');
            setError(null);
          }}
          className="min-h-[24px] text-[12.5px] px-2 py-0.5 cursor-pointer"
        >
          Cancel
        </Button>
      </div>
      {error && <p role="alert" className="text-[12.5px] text-destructive">{error}</p>}
    </form>
  );
}

/**
 * One checkpoint of PLAN.md: whether it is done, how far its steps are, what waits for the user, and the first steps.
 * Folded, it is the header alone, as one button that opens it.
 */
export function BoardCheckpoint({ id, data, width }: NodeProps<CheckpointNode>) {
  const titleId = useId();
  const actions = useContext(BoardActionsContext);
  const fallbackMutation = useAnswerDecision(actions?.workspaceId ?? '');
  const handleAnswer = async (key: string, answer: string, expected?: string, options?: AnswerOptions) => {
    if (actions?.answerDecision) {
      return actions.answerDecision(key, answer, expected, options);
    }
    if (actions?.workspaceId) {
      await fallbackMutation.mutateAsync({ key, answer, expected, ...(options ?? {}) });
      return true;
    }
    return false;
  };

  const waiting = data.waiting.length + data.moreWaiting;
  const border = data.done ? 'border-success/50' : 'border-border';
  if (!data.open) {
    return <FoldedGroup id={id} className={cn('rounded-xl border bg-card text-card-foreground hover:bg-accent/40', border)}
      label={summaryLabel(data.kind === 'plan'
        ? [data.title, planSubtitle(data, false), waiting > 0 && waitingText(waiting).toLowerCase()]
        : [data.title, data.done ? 'done' : 'not done', stepsText(data).toLowerCase(), waiting > 0 && waitingText(waiting).toLowerCase()])}>
      <span className="block h-10 w-full pr-6">
        <span className={cn('block w-full text-sm font-semibold leading-5 text-foreground', data.kind === 'plan' ? 'truncate' : 'line-clamp-2')} title={data.title}>{data.title}</span>
        {data.kind === 'plan' && <span className="block w-full truncate text-[12.5px] leading-5 text-muted-foreground">{planSubtitle(data, false)}</span>}
      </span>
      <FrameFacts data={data} />
    </FoldedGroup>;
  }
  if (data.waitingOnly) return <WaitingFrame id={id} data={data} border={border} titleId={titleId} width={width} />;

  const cpKey = data.checkpointKey ?? (data.kind === 'plan' ? undefined : id.replace(/^area:checkpoint:|^checkpoint:/, ''));

  return <article
    tabIndex={-1}
    aria-labelledby={titleId}
    className={cn('flex h-full w-full flex-col overflow-hidden rounded-xl border bg-card text-card-foreground shadow-xs', border)}
  >
    <Anchors />
    <header className="relative border-b border-border/60 px-3 pt-3" style={{ height: BOARD_SIZE.frameHeader }}>
      {data.kind === 'plan'
        ? <div className="h-10 pr-6">
          <h2 id={titleId} className="nodrag select-text truncate text-sm font-semibold leading-5 text-foreground">{data.title}</h2>
          <p className="nodrag select-text truncate text-[12.5px] leading-5 text-muted-foreground">{planSubtitle(data, true)}</p>
        </div>
        : <h2 id={titleId} className="nodrag select-text line-clamp-2 h-10 pr-6 text-sm font-semibold leading-5 text-foreground" title={data.title}>{data.title}</h2>}
      <FrameFacts data={data} />
      {data.collapsible !== false && <FoldButton id={id} title={data.title} />}
    </header>
    {data.waiting.length > 0 && <ul aria-label="Decisions waiting for you" className="nowheel min-h-0 max-h-60 overflow-y-auto space-y-2 p-2.5">
      {data.waiting.map((decision) => (
        <WaitingDecisionCard key={decision.key} decision={decision} onAnswer={handleAnswer} checkpoint={data.kind === 'checkpoint' ? data.title : undefined} />
      ))}
      {data.moreWaiting > 0 && <li className="flex items-center gap-1.5 px-3 text-[12.5px] text-muted-foreground" style={{ height: BOARD_SIZE.moreRow }}><span aria-hidden="true" className="size-2 rounded-full bg-info-foreground" />+{data.moreWaiting} more waiting</li>}
    </ul>}
    {!data.waitingOnly && <div className="nowheel min-h-0 flex-1 overflow-y-auto px-3">
      <ul>
        {data.steps.map((step) => {
          const isBusy = Boolean(actions?.busyStepKeys?.has(step.key));
          const stepError = actions?.stepErrors?.[step.key];
          return (
            <li key={step.key} className="flex items-center gap-2 text-[12.5px]" style={{ height: BOARD_SIZE.stepRow }}>
              <StepCheck
                testId={`checkpoint-step-checkbox-${step.key}`}
                checked={step.done}
                label={step.done ? `Mark "${plainText(step.text)}" not done` : `Mark "${plainText(step.text)}" done`}
                title={stepError ?? (step.done ? `Mark "${plainText(step.text)}" not done` : `Mark "${plainText(step.text)}" done`)}
                disabled={!actions?.toggleStep || isBusy || Boolean(actions?.readOnly)}
                busy={isBusy}
                pressable={Boolean(actions?.toggleStep)}
                className="nodrag nopan"
                onToggle={() => { void actions?.toggleStep?.(step.key, !step.done, step.text, step.rev); }}
              />
              <span className={cn('min-w-0 flex-1 truncate', step.done ? 'text-muted-foreground line-through' : 'text-foreground')} title={plainText(step.text)}>
                <span className="sr-only">{step.done ? 'Done: ' : 'Not done: '}</span><InlinePlanMarkdown content={step.text} />
              </span>
              {stepError && <span role="alert" className="shrink-0 text-[12.5px] text-destructive">{stepError}</span>}
            </li>
          );
        })}
        {data.steps.length === 0 && <li className="flex items-center text-[12.5px] text-muted-foreground" style={{ height: BOARD_SIZE.stepRow }}>No steps yet</li>}
        {data.moreSteps > 0 && <li className="flex items-center text-[12.5px] text-muted-foreground" style={{ height: BOARD_SIZE.moreRow }}>+{data.moreSteps} more</li>}
      </ul>
      {!actions?.readOnly && <AddStepInline checkpointKey={cpKey} workspaceId={actions?.workspaceId} />}
    </div>}
    {data.check && !data.done && (() => {
      const checkKey = cpKey ?? id.replace(/^area:checkpoint:|^checkpoint:/, '');
      return <CheckpointCheckFooter data={data} cpKey={checkKey} />;
    })()}
  </article>;
}
