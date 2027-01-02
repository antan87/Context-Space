import { useLayoutEffect, useRef, type Ref } from 'react';
import { Late } from '../../components/Late.js';
import { ArrowRight, Check, ChevronDown, MessageCircleQuestion, RefreshCw } from 'lucide-react';

import { ApiError } from '../../lib/api/client.js';
import { checkpointErrorText, planFocusLine } from '../plan/planLabels.js';
import { focusText as textOf, type Focus } from '../plan/focus.js';
import { Button, chipClass, ContextRing, IconButton, Popover, PopoverPopup, questionSurface } from '../../design/index.js';
import { cn } from '../../lib/utils.js';
import type { PlanFileView } from '../plan/planFile.js';
import type { OpenQuestion, ProgressFacts, WorkGuidance } from '../../types.js';
import { ProgressPanel } from './ProgressPanel.js';
import { currentMilestoneIndex, factsLine, goalLine, ringMilestones, stripState, type NextAction } from './progressView.js';
import { AiClosedBar, PlanQuestionBar } from './StripNotices.js';
import { planQuestionFor } from './stripPlan.js';
import type { WhereAreWe } from './useWhereAreWe.js';

const RING_SIZE = 20;

export interface WhereAreWeBarProps {
  facts: ProgressFacts;
  guidance?: WorkGuidance;
  action: NextAction | null;
  expanded: boolean;
  panelId: string;
  notice: string;
  /** Questions in the plan that wait for the developer, beside the AI's chat questions. */
  planQuestions?: number;
  toggleRef?: Ref<HTMLButtonElement>;
  /** The plan and its focus come from a separate request from the lifecycle facts. */
  plan?: Pick<PlanFileView, 'checkpoints' | 'steps'>;
  planError?: boolean;
  planLoading?: boolean;
  focus?: Focus | null;
  onToggle: () => void;
  onNext: (action: NextAction) => void;
}

/**
 * Where the work stands, in one line in the chat's toolbar: the ring, what is being worked on now (else the
 * goal), the state, a few checkable facts, and the Next button. The goal is in the tooltip.
 */
export function WhereAreWeBar({ facts, guidance, action, expanded, panelId, notice, planQuestions = 0, toggleRef, plan, planError, planLoading, focus, onToggle, onNext }: WhereAreWeBarProps) {
  const goal = goalLine(guidance, plan && !planError ? facts : undefined);
  const current = facts.milestones.find((milestone) => milestone.id === facts.currentMilestoneId);
  const focusText = textOf(focus);
  const focusLine = plan || focus || planError || planLoading ? planFocusLine(plan, focus ?? null, planError) : undefined;
  const openWork = Boolean(focusLine?.word);
  const state = planQuestions > 0 && stripState(facts, openWork).tone !== 'needs' ? { tone: 'needs' as const, label: 'Needs you' } : stripState(facts, openWork);
  const showState = state.label !== 'No plan yet' && state.label !== focusLine?.label
    && (state.label !== 'All done' || (!planError && !planLoading));
  const line = factsLine(facts, openWork);
  const tooltip = [goal.full ?? goal.text, ...line].filter(Boolean).join(' · ');
  // "Continue" on the milestone already named as Now says nothing more, so it is one word there.
  const nextLabel = action && ((focusText && action.label === `Continue "${focusText}"`) || (!focusText && current && action.label === `Continue "${current.title}"`)) ? 'Continue' : action?.label;
  // What is worked on keeps its room first; the state, Next and the facts follow as the toolbar allows.
  return (
    <div className="flex min-w-0 items-center gap-1.5 overflow-hidden">
      <button
        ref={toggleRef} type="button" aria-expanded={expanded} aria-controls={panelId} onClick={onToggle} title={tooltip || undefined}
        className="flex h-6 min-w-0 flex-1 items-center gap-2 overflow-hidden rounded-md px-1.5 text-left outline-none hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring"
      >
        {/* The counts are in the facts line, so the ring is left out of the accessible name. */}
        <ContextRing aria-hidden="true" size={RING_SIZE} milestones={ringMilestones(facts)} currentIndex={currentMilestoneIndex(facts)} />
        <span className="min-w-[4rem] flex-1 truncate text-xs font-medium text-foreground">
          {focusLine ? <>{focusLine.word && <span className="font-normal text-muted-foreground">{focusLine.word}: </span>}{focusLine.text}</>
            : goal.text || <span className="font-normal text-muted-foreground">No goal set yet</span>}
        </span>
        {showState && (
          <span className="hidden shrink-0 @[16rem]:inline"><span className="state-chip text-xs!" data-tone={state.tone}>{state.label}</span></span>
        )}
        <span className="hidden min-w-0 shrink truncate text-xs text-muted-foreground @[46rem]:inline">
          {line.map((fact) => <span key={fact}><span aria-hidden="true"> &middot; </span>{fact}</span>)}
        </span>
        <ChevronDown aria-hidden="true" className={cn('size-3.5 shrink-0 text-muted-foreground transition-transform', expanded && 'rotate-180')} />
      </button>
      {/* The Next button takes at most 35% of the strip, so from 24rem (where it shows) the toggle keeps room for the focus,
          the longest state chip ("Checkpoints done") and the chevron, and the chip never runs under the button. */}
      {action && (
        <span className="hidden min-w-0 max-w-[min(14rem,35%)] shrink @[24rem]:inline-flex">
          <Button
            size="xs" variant="ghost" className="min-w-0 max-w-full text-xs! text-foreground" title={action.reason}
            aria-label={`Next: ${action.label}. ${action.reason}`}
            onClick={() => onNext(action)}
          >
            <span className="truncate">{nextLabel}</span>
            <ArrowRight aria-hidden="true" className="text-primary" />
          </Button>
        </span>
      )}
      {/* Always present, so a screen reader hears the notice; it is shown above the chat while there is one. */}
      <span role="status" className="sr-only">{notice}</span>
    </div>
  );
}

export interface AnswerBarProps {
  /** The newest question the AI is waiting on. */
  question: OpenQuestion;
  /** What it holds up in the plan, when the AI put it there. */
  context?: string;
  /** How many older ones are still open. */
  earlier: number;
  acknowledging: boolean;
  onFill: (text: string) => void;
  onAcknowledge: () => void;
  onShowAll: () => void;
}

/**
 * What the AI is waiting for, in plain sight above the chat, with its suggested answers one click away. A suggested
 * answer is typed into the prompt and the developer presses Enter; the line they send closes the question, so there
 * is nothing else to mark. The check is for an answer given some other way.
 */
export function AnswerBar({ question, context, earlier, acknowledging, onFill, onAcknowledge, onShowAll }: AnswerBarProps) {
  const options = question.options ?? [];
  // A new question starts at its first line, in the same box, so the keyboard stays where it is.
  const words = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { if (words.current) words.current.scrollTop = 0; }, [question.id]);
  return (
    <div role="group" aria-label="The AI is waiting for your answer" className={cn(questionSurface(), 'mx-2 my-2 flex items-start gap-2.5 py-2 pl-2.25 pr-3')}>
      <MessageCircleQuestion aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-info-foreground" />
      <div className="min-w-0 flex-1">
        {context && <p className="mb-1 inline-block max-w-full rounded-md bg-info/10 px-2 py-0.5 text-[12px] font-medium leading-snug text-info-foreground break-words [overflow-wrap:anywhere]">{context}</p>}
        {/* The agent wrote this: plain text only. */}
        <div ref={words} role="region" aria-label="Question text" tabIndex={0} className="max-h-[min(20vh,6rem)] overflow-y-auto">
          <p className="whitespace-pre-wrap break-words [overflow-wrap:anywhere] text-[13px] leading-snug text-foreground">{question.message}</p>
        </div>
        <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1.5">
          {options.length > 0 && (
            <div role="group" aria-label="Suggested answers" className="flex flex-wrap gap-1.5">
              {options.map((option) => (
                <button key={option} type="button" className={cn(chipClass(), 'text-[12px]')} title="Adds this to the chat prompt. You press Enter." onClick={() => onFill(option)}>{option}</button>
              ))}
            </div>
          )}
          <span className="text-[12px] text-muted-foreground">
            {options.length > 0 ? 'Pick one and press Enter, or type your own answer in the chat.' : 'Type your answer in the chat and press Enter.'}
          </span>
          {earlier > 0 && (
            <button type="button" onClick={onShowAll} className="cursor-pointer text-[12px] text-muted-foreground underline underline-offset-2 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 rounded">
              {earlier === 1 ? '1 earlier question' : `${earlier} earlier questions`}
            </button>
          )}
        </div>
      </div>
      <IconButton label="I answered in the chat" icon={<Check />} disabled={acknowledging} onClick={onAcknowledge} />
    </div>
  );
}


/** The summary in the chat's toolbar, and the panel behind it, which opens over the chat. */
export function WhereAreWeSummary({ strip }: { strip: WhereAreWe }) {
  const anchor = useRef<HTMLElement>(null);
  const { facts, factsQuery } = strip;
  const focus = strip.focus;
  if (!facts) {
    return (
      <section aria-label="Where are we" className="flex min-h-6 min-w-0 items-center gap-2 px-1.5 text-[12px] text-muted-foreground">
        <ContextRing aria-hidden="true" size={RING_SIZE} milestones={[]} />
        {factsQuery.isError ? (
          <>
            <span role="status" className="truncate">Progress is unavailable{factsQuery.error instanceof ApiError ? ` (${checkpointErrorText(factsQuery.error.message)})` : ''}.</span>
            <Button size="xs" variant="ghost" onClick={() => { void factsQuery.refetch(); }}><RefreshCw aria-hidden="true" />Try again</Button>
          </>
        ) : <Late><span role="status">Loading progress...</span></Late>}
      </section>
    );
  }
  return (
    <section aria-label="Where are we" ref={anchor} className="@container min-w-0">
      <WhereAreWeBar
        facts={facts} guidance={strip.guidance} action={strip.action} expanded={strip.expanded} panelId={strip.panelId} notice={strip.notice}
        planQuestions={strip.planQuestions.length} toggleRef={strip.toggleRef} plan={strip.plan} planError={strip.planError} planLoading={!strip.plan && !strip.planError} focus={focus}
        onToggle={() => { if (strip.expanded) strip.closePanel(); else strip.openPanel(); }} onNext={strip.runNext}
      />
      <Popover open={strip.expanded} onOpenChange={(open) => { if (!open) strip.closePanel(); }}>
        <PopoverPopup anchor={anchor} align="start" className="w-[min(48rem,calc(100vw-1.5rem))]">
          <div id={strip.panelId} role="region" aria-label="Progress details" className="max-h-[min(70vh,32rem)] overflow-y-auto pr-1">
            <ProgressPanel
              id={strip.panelId} facts={facts} guidance={strip.guidance} proposals={strip.proposals} focusSection={strip.section}
              planQuestions={strip.planQuestions} hasMilestones={facts.milestones.length > 0}
              changes={strip.changes.data} changesError={strip.changes.isError ? 'Could not list the changed files.' : undefined}
              acknowledging={strip.acknowledge.isPending}
              onReopen={async (stepId, reason) => {
                try { await strip.reopen.mutateAsync({ stepId, reason }); return null; }
                catch (error) { return error instanceof Error ? checkpointErrorText(error.message) : 'Could not reopen the checkpoint.'; }
              }}
              onDismissProposal={strip.dismissProposal}
              onFill={strip.fill} onOpenFile={strip.openFile}
              onAnswer={strip.answerInPlan}
              onAcknowledge={() => strip.acknowledge.mutate()}
            />
          </div>
        </PopoverPopup>
      </Popover>
    </section>
  );
}

/**
 * What waits for the developer, above the chat while there is something: the AI's question in the chat
 * (with what it holds up in the plan), else a question in the plan to answer here, else what the AI closed.
 * One at a time, so the chat keeps its room; the panel lists everything.
 */
export function WhereAreWeNotices({ strip }: { strip: WhereAreWe }) {
  const { questions, planQuestions, closes, plan, notice } = strip;
  const latest = questions[questions.length - 1];
  const twin = latest ? planQuestionFor(plan, latest) : undefined;
  const close = closes[0];
  const closedTitle = close?.label ?? '';
  return (
    <>
      {latest ? (
        <AnswerBar
          question={latest} earlier={questions.length - 1} acknowledging={strip.acknowledge.isPending}
          context={twin?.holdsUp ? `Holds up ${twin.holdsUp}` : undefined}
          onFill={strip.fill} onAcknowledge={() => strip.acknowledge.mutate()} onShowAll={() => strip.openPanel('open')}
        />
      ) : planQuestions[0] ? (
        <PlanQuestionBar
          key={planQuestions[0].id} item={planQuestions[0]} more={planQuestions.length - 1} busy={strip.changePlan.isPending}
          error={strip.changePlan.error instanceof Error ? strip.changePlan.error.message : undefined}
          onAnswer={(answer) => strip.answerInPlan(planQuestions[0]!.id, answer)} onShowAll={() => strip.openPanel('open')}
        />
      ) : close ? (
        <AiClosedBar
          workspace={strip.workspace} entry={close} title={closedTitle} more={closes.length - 1}
          onReopen={(reason) => strip.reopenInPlan(close.itemId, reason)} onSeen={strip.seeCloses}
          onOpenPlan={() => strip.navigate(`/workspaces/${encodeURIComponent(strip.workspace)}/board`)}
        />
      ) : null}
      {notice && <p aria-hidden="true" className="border-b border-border bg-card px-3 py-1 text-xs text-muted-foreground">{notice}</p>}
    </>
  );
}
