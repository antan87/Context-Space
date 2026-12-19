import { Diagram } from '../../components/Diagram.js';
import { createContext, Fragment, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type MouseEvent, type MutableRefObject, type ReactNode } from 'react';
import { type NodeProps } from '@xyflow/react';
import { Check, ChevronDown, ChevronRight, ChevronUp, CircleCheck, Circle, CircleHelp, ExternalLink, FileImage, FileText, GitCommitHorizontal, GitCompare, PanelRightOpen, Plus, ShieldCheck, StickyNote, TriangleAlert } from 'lucide-react';

import { ChatMarkdown } from '../../components/ChatMarkdown.js';
import { classifyMarkdownLink } from '../../components/markdownLinks.js';
import { InlinePlanMarkdown } from '../../components/InlinePlanMarkdown.js';
import { cn } from '../../lib/utils.js';
import { useAnswerDecision, useChangePlanFile, type AnswerOptions } from '../plan/planFile.js';
import { suggestedAnswers } from '../plan/planView.js';
import { plainText } from '../../lib/plainText.js';
import { agoText } from '../plan/whatsNew.js';
import { artifactAuthorLabel } from '../documents/artifactAuthor.js';
import { CommitNotesContext, noteCountText, notesOfCommit, requestNotesView } from './commitNotes.js';
import { BoardActionsContext, BoardReadingContext, firstControl, parseCommitNodeId, pictureSrc } from './boardActions.js';
import { ANSWER_HOLD_OFF_MS } from './answerHoldOff.js';
import { fitNewsItems, newsButtonFit } from './boardCountNav.js';
import { AREA_ROW, areaCountItems, areaCounts, areaFocusWord, areaRowSecondaryRoom, foldLabel, isStepless, MINI_STATUS_LINE, miniCountLine, miniShowsPicture, stepCountWidth, stepsText, textEm, waitingText, type AreaData, type AreaFoldNode, type AreaMiniNode, type AreaNode, type AreaRowNode } from './boardAreas.js';
import { answerCountWords, codeHeadParts, codeStatus, codeOpenLine, differingLines, readableText, type AnswerCardData } from './questionsArea.js';
import { answersThatFit, ROW_SIZE, READABLE_ZOOM, type AnswersFit } from './boardRows.js';
import { BOARD_SIZE, moreText, type AnswerNode, type BoardDecision, type CheckpointData, type CheckpointNode, type CommitNode, type DocumentNode, type LaneNode, type PlaceholderNode, type UncommittedNode } from './boardLayout.js';
import { openCodeWindow } from '../workspace-shell/openRequests.js';
import {
  Badge, Button, CARD_BRICK as BRICK, CARD_FOCUS, chipClass, Dialog, DialogClose, DialogDescription,
  DialogFooter, DialogHeader, DialogPanel, DialogPopup, DialogTitle, DialogTrigger, FreshDot, Input, questionSurface, StepCheck,
} from '../../design/index.js';
import { askCard } from './askText.js';
import { Anchors, AskCompact, brickPress, hasDragSelection, TITLE_BUTTON } from './cards/cardParts.js';
import { summaryLabel } from './summaryLabel.js';
import { BoardNote } from './cards/NoteCard.js';
import { BoardFile } from './cards/FileCard.js';

import { BoardRowHead } from './rows/RowHead.js';
import { BoardFoldRow, BoardMoreTile, BoardPager } from './rows/RowControls.js';

// eslint-disable-next-line react-refresh/only-export-components -- re-exported so BoardSection reaches the card helpers only through this file
export { BoardNote, BoardFile, BoardRowHead, BoardFoldRow, BoardMoreTile, BoardPager, hasDragSelection };

const ROLE_LABEL = { requirements: 'Requirements', design: 'Design', evidence: 'Evidence', reference: 'Reference' } as const;
const STATUS_LABEL = { draft: 'Draft', approved: 'Approved', superseded: 'Superseded' } as const;
const STATUS_BADGE = { draft: 'warning', approved: 'success', superseded: 'secondary' } as const;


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

interface WaitingDecisionCardProps {
  decision: BoardDecision;
  onAnswer: (key: string, answer: string, expected?: string, options?: AnswerOptions) => Promise<boolean>;
  /** The width of the node the card is on, when it is the compact card of the Area's waiting frame: one line of answers, the rest in a dialog. */
  width?: number;
  /** Said when the card leaves the board with its dialog open and no answer sent: the question changed in the plan (or was answered elsewhere). */
  onLost?: () => void;
  /** The checkpoint the question belongs to, when it shows in a frame of one: "Ask in CLI" names it. */
  checkpoint?: string;
}

/** A story answer hands focus to the replacement view when its question leaves. */
function claimStoryAnswerFocus(question: HTMLElement, story: HTMLElement, dialog: Element | null) {
  question.dataset.answerFocus = '';
  const listeners = new AbortController();
  let abandoned = false;
  const observer = new MutationObserver(() => restore(true));
  const stop = () => {
    listeners.abort();
    observer.disconnect();
  };
  const abandonOutside = (event: Event) => {
    const target = event.target;
    if (target instanceof Node && !question.contains(target) && !dialog?.contains(target)) {
      abandoned = true;
      stop();
    }
  };
  const capture = { capture: true, signal: listeners.signal };
  document.addEventListener('focusin', abandonOutside, capture);
  document.addEventListener('pointerdown', abandonOutside, capture);

  function restore(nextCard: boolean) {
    if (abandoned || question.isConnected) return;
    stop();
    const active = document.activeElement;
    if (!story.isConnected || (active !== document.body && !question.contains(active) && !dialog?.contains(active))) return;
    const target = (nextCard ? story.querySelector<HTMLElement>('[data-testid^="decision-card-"]') : null)
      ?? story.querySelector<HTMLElement>('[data-row-fallback]');
    target?.focus({ preventScroll: true });
  }

  return {
    abandoned: () => abandoned,
    saved() {
      if (abandoned) return;
      // Observe the commit even if it removes the whole story.
      if (question.isConnected) observer.observe(document.body, { childList: true, subtree: true });
      else restore(false); // A live change has already replaced the question.
    },
    failed() {
      delete question.dataset.answerFocus;
      if (question.isConnected) stop();
      else restore(false);
    },
  };
}

/** On the canvas the next card or Now row may need a few frames to draw. */
function focusAfterAnswer(card: HTMLElement, nextTestId: string | null, ownKey: string | null) {
  const area = card.closest('#board-area') ?? document;
  let frames = 0;
  const lost = () => {
    const active = document.activeElement;
    return !active || active === document.body || !active.isConnected || document.querySelector('[data-testid="decision-dialog"]')?.contains(active) === true;
  };
  const attempt = () => {
    if (!area.isConnected) return;
    frames += 1;
    if (!lost()) return;
    const cards = Array.from(area.querySelectorAll<HTMLElement>('[data-testid^="decision-card-"]'));
    const target = (ownKey && cards.find((entry) => entry.dataset.testid === `decision-card-${ownKey}`))
      || (nextTestId && cards.find((entry) => entry.dataset.testid === nextTestId))
      || cards[0];
    // Never on an answer button: a second press meant for the first decision would answer this one unread. The next Tab reaches its answers.
    if (target) { target.focus({ preventScroll: true }); return; }
    if (frames < 20) { requestAnimationFrame(attempt); return; }
    (area.querySelector<HTMLElement>('[data-row-fallback]') ?? area.querySelector<HTMLElement>('[data-row-control]:not([data-row-control="row:waiting"])'))?.focus({ preventScroll: true });
  };
  requestAnimationFrame(attempt);
}


const lastAnswerOnFrame = new WeakMap<object, number>();
const frameOf = (element: Element) => element.closest('#board-area') ?? document;

/**
 * The one place that decides whether a press on a suggested answer counts. Spread on the card; it sees every press first (also those from
 * the dialog, which is a child of the card in React). A repeat of a held key, the second press of a double click, and any press within
 * the hold-off after an answer on this frame are dropped; a deliberate press later answers.
 */
const answerPressGuard = {
  onClickCapture(event: ReactMouseEvent<HTMLElement>) { guardPress(event, event.detail > 1); },
  onKeyDownCapture(event: ReactKeyboardEvent<HTMLElement>) { if (event.key === 'Enter' || event.key === ' ') guardPress(event, event.repeat); },
};
function guardPress(event: { type: string; nativeEvent: Event; target: EventTarget; currentTarget: HTMLElement; preventDefault(): void; stopPropagation(): void }, repeated: boolean) {
  const button = (event.target as Element).closest?.('[role="group"] button');
  // (the dialog is drawn outside the card, but its presses reach the card's handlers through React)
  if (!button) return;
  // an event is decided once: it can reach this handler more than once on its way, and must not be dropped by its own stamp
  const decided = decisions.get(event.nativeEvent);
  const frame = frameOf(event.currentTarget);
  const drop = decided ?? (repeated || performance.now() - (lastAnswerOnFrame.get(frame) ?? -Infinity) < ANSWER_HOLD_OFF_MS);
  decisions.set(event.nativeEvent, drop);
  if (drop) {
    event.preventDefault(); event.stopPropagation();
    // The mouse-down of a dropped click has already put the focus on this card's answer, with no ring: a later Enter would answer unread.
    // The keyboard goes to the card itself (the click comes after the mouse-down, so the browser's own focus has happened).
    if (event.type === 'click' && event.currentTarget.contains(button) && document.activeElement === button) event.currentTarget.focus({ preventScroll: true });
    return;
  }
  if (event.type === 'click' && decided === undefined) lastAnswerOnFrame.set(frame, performance.now());
}
const decisions = new WeakMap<Event, boolean>();

/** Whether a box can scroll, kept up to date when it or its content changes size (a font loads, the window is resized). */
function useScrolls<T extends HTMLElement>(): [(el: T | null) => void, boolean, MutableRefObject<T | null>] {
  const ref = useRef<T | null>(null);
  const [scrolls, setScrolls] = useState(false);
  const observer = useRef<ResizeObserver | null>(null);
  const attach = useCallback((el: T | null) => {
    observer.current?.disconnect();
    ref.current = el;
    if (!el) return;
    const measure = () => setScrolls(el.scrollHeight > el.clientHeight + 1);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    observer.current = new ResizeObserver(measure);
    observer.current.observe(el);
    for (const child of Array.from(el.children)) observer.current.observe(child);
  }, []);
  return [attach, scrolls, ref];
}

/** What answering a decision takes: its suggested answers, a free answer, and whether the last try failed. */
function useDecisionAnswer({ decision, onAnswer, onLost }: WaitingDecisionCardProps) {
  const actions = useContext(BoardActionsContext);
  const [customAnswer, setCustomAnswer] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const failure = error ?? actions?.decisionErrors?.[decision.key] ?? null;
  const displayError = failure && failure !== dismissed ? failure : null;

  const options = useMemo(() => {
    if (decision.suggested && decision.suggested.length > 0) return decision.suggested;
    if (decision.detail) {
      const line = decision.detail.split('\n').find((l) => /^(?:suggested answers|suggested)\s*:/i.test(l.trim()));
      if (line) {
        return line.trim().replace(/^(?:suggested answers|suggested)\s*:\s*/i, '').split(' · ').map((s) => s.trim()).filter(Boolean);
      }
    }
    return suggestedAnswers(decision.detail);
  }, [decision.suggested, decision.detail]);

  // Dialog and story answers wait for confirmation. Canvas answers pressed directly on the card are optimistic.
  const refocus = useRef<(() => void) | null>(null);
  const sent = useRef(false);
  const dialogDecision = useRef<{ question: string; rev?: number; dbId?: string } | null>(null);
  const captureDialog = () => { dialogDecision.current = { question: decision.question, rev: decision.rev, dbId: actions?.planDbId }; };
  const submitAnswer = async (answer: string, fromDialog = false, card?: HTMLElement | null) => {
    const text = answer.trim();
    if (!text || saving) return;
    const active = document.activeElement as HTMLElement | null;
    const dialog = active?.closest('[data-testid="decision-dialog"]') ?? null;
    const question = card?.closest<HTMLElement>('[data-story-step]');
    const focusedCard = card && ((question ?? card).contains(active) || dialog) ? card : null;
    const story = question?.closest<HTMLElement>('[data-area-story]');
    const storyFocus = focusedCard && question && story ? claimStoryAnswerFocus(question, story, dialog) : null;
    if (story) story.dataset.savingAnswers = String(Number(story.dataset.savingAnswers ?? 0) + 1);
    const next = card?.nextElementSibling?.getAttribute('data-testid') ?? null;
    if (fromDialog) refocus.current = () => {
      if (active?.isConnected && !storyFocus?.abandoned()) active.focus({ preventScroll: true });
    };
    if (card) lastAnswerOnFrame.set(frameOf(card), performance.now());
    setSaving(true);
    sent.current = true;
    setError(null);
    setDismissed(null);
    try {
      const observed = fromDialog && dialogDecision.current
        ? dialogDecision.current
        : { question: decision.question, rev: decision.rev, dbId: actions?.planDbId };
      const options: AnswerOptions = {
        ...(observed.rev !== undefined ? { rev: observed.rev, dbId: observed.dbId } : {}),
        ...(fromDialog ? { optimistic: false } : {}),
      };
      const ok = await onAnswer(decision.key, text, observed.question, fromDialog || observed.rev !== undefined ? options : undefined);
      if (!ok) { setError('Could not save answer.'); sent.current = false; }
      if (ok && storyFocus) storyFocus.saved();
      else if (ok && focusedCard) focusAfterAnswer(focusedCard, next, null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save answer.');
      sent.current = false;
      if (focusedCard && !fromDialog) {
        if (!storyFocus) focusAfterAnswer(focusedCard, null, decision.key);
        else refocus.current = () => {
          if (focusedCard.isConnected && !storyFocus.abandoned() && document.activeElement === document.body) {
            focusedCard.focus({ preventScroll: true });
          }
        };
      }
    } finally {
      if (story) {
        const remaining = Number(story.dataset.savingAnswers) - 1;
        if (remaining > 0) story.dataset.savingAnswers = String(remaining);
        else delete story.dataset.savingAnswers;
      }
      if (!sent.current) {
        storyFocus?.failed();
        if (question && !question.isConnected && !storyFocus?.abandoned()) onLost?.();
      }
      setSaving(false);
    }
  };
  // The keyboard stays on what it was on in the dialog while it saves and when the answer fails (the buttons are off for a moment)
  useEffect(() => {
    if (saving || !refocus.current) return;
    const restore = refocus.current;
    refocus.current = null;
    restore();
  }, [saving, displayError]);

  return { actions, options, sent, customAnswer, setCustomAnswer, saving, displayError, dismissError: () => { setDismissed(failure); setError(null); }, submitAnswer, captureDialog };
}

// Hairline (R1d): the suggested answers are chips (28 px, `--r-md`, a 1 px border, no fill). 13.5 px text is 12 px at the least zoom of the overview (0.9).
const ANSWER_BUTTON = `${chipClass()} text-[13.5px]`;
const GHOST_BUTTON = 'nodrag nopan inline-flex h-7 shrink-0 items-center whitespace-nowrap rounded-md px-2 text-[13.5px] text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1';

/** Asks about the question in the CLI; the question without its marks. */
function AskInCliButton({ question, checkpoint, onAsk }: { question: string; checkpoint?: string; onAsk?: () => void }) {
  const actions = useContext(BoardActionsContext);
  if (!actions?.askInCLI || actions.readOnly) return null;
  const plain = plainText(question) || question;
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        onAsk?.();
        actions.askInCLI?.(askCard({ kind: 'question', question, checkpoint }));
      }}
      className="btn-ask-card nodrag nopan inline-flex h-6 min-h-[24px] items-center gap-1 rounded px-2 text-[12px] text-muted-foreground hover:text-foreground hover:bg-background/80 transition-colors cursor-pointer"
      title={`Ask about "${plain}" in CLI`}
    >
      <span>Ask in CLI</span>
      <span aria-hidden="true">↗</span>
    </button>
  );
}

/**
 * A waiting decision on the Area's frame: a fixed card that never scrolls. The question is up to two lines (all of it in the dialog and the
 * title), then one line: the suggested answers that fit whole, one press answers, and a quiet button that opens the dialog with every answer,
 * the full question, a free answer and "Ask in CLI". A failed answer is said in place of the answers on that line, so the card keeps its height.
 */
function CompactDecisionCard(props: WaitingDecisionCardProps) {
  const { decision, width = ROW_SIZE.decisionWidth } = props;
  const { options, sent, customAnswer, setCustomAnswer, saving, displayError, dismissError, submitAnswer, captureDialog } = useDecisionAnswer(props);
  const estimate = useMemo(() => answersThatFit(options, width), [options, width]);
  const answerLine = useRef<HTMLDivElement>(null);
  const answerMeasure = useRef<HTMLDivElement>(null);
  const [measured, setMeasured] = useState<{ options: string[]; fit: AnswersFit } | null>(null);
  const fit = measured?.options === options ? measured.fit : estimate;
  useLayoutEffect(() => {
    const line = answerLine.current;
    const probes = answerMeasure.current;
    if (!line || !probes) return;
    const measure = () => {
      const room = line.getBoundingClientRect().width;
      if (room <= 0) return;
      // All dimensions are in screen pixels, including the gap: no rounded offsetWidth or guessed font metrics.
      const next = answersThatFit(options, width, {
        line: room,
        buttons: Array.from(probes.querySelectorAll('[data-answer-width]'), (el) => el.getBoundingClientRect().width),
        ghost: Math.max(...Array.from(probes.querySelectorAll('[data-ghost-width]'), (el) => el.getBoundingClientRect().width)),
        gap: probes.querySelector('[data-answer-gap]')!.getBoundingClientRect().width,
      });
      const held = document.activeElement;
      // If a late font/resize hides the focused answer, its complete version stays behind this control.
      if (held instanceof HTMLElement && line.contains(held) && held.closest('[data-testid="decision-answers"]')
        && !next.shown.includes(held.textContent ?? '')) {
        line.querySelector<HTMLElement>('[data-testid="decision-more-answers"]')?.focus({ preventScroll: true });
      }
      setMeasured((previous) => previous?.options === options && previous.fit.ghost === next.ghost
        && previous.fit.shown.length === next.shown.length && previous.fit.shown.every((option, i) => option === next.shown[i])
        ? previous : { options, fit: next });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(line);
    for (const el of probes.children) observer.observe(el);
    return () => observer.disconnect();
  }, [options, width]);
  const plain = plainText(decision.question);
  const [open, setOpen] = useState(false);
  const card = useRef<HTMLLIElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [questionRef, questionScrolls, question] = useScrolls<HTMLDivElement>();
  const [answersRef, answersScroll] = useScrolls<HTMLDivElement>();
  // "Other answer…" opens on the free answer; "All answers…" opens on the question, so that neither a second Enter nor a space answers by
  // accident: an answer needs a press of its own. The question is read first by a screen reader, and Tab reaches the answers from it.
  const allAnswers = fit.hidden > 0;
  const [again, setAgain] = useState(false);
  // When the question changes, the card and its dialog go. Report the loss of an unsent answer.
  const openNow = useRef(false);
  useEffect(() => { openNow.current = open; }, [open]);
  const onLost = props.onLost;
  useEffect(() => () => { if (openNow.current && !sent.current) onLost?.(); }, [onLost, sent]);
  useEffect(() => {
    if (!again || displayError) return;
    setAgain(false);
    card.current?.querySelector<HTMLElement>('[role="group"] button:not(:disabled), [data-testid="decision-more-answers"]')?.focus({ preventScroll: true });
  }, [again, displayError]);

  return (
    <li
      ref={card}
      tabIndex={-1}
      {...answerPressGuard}
      data-testid={`decision-card-${decision.key}`}
      style={{ height: ROW_SIZE.decisionCard }}
      className="relative nodrag nopan box-border outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 flex flex-col justify-between overflow-hidden rounded-lg border border-border px-2.5 py-[7px] text-foreground"
    >
      <div className="flex items-start gap-2">
        <CircleHelp aria-hidden="true" className="mt-px size-4 shrink-0 text-info-foreground" />
        <span className="nodrag select-text line-clamp-2 min-w-0 break-words text-[14px] font-medium leading-[18px]" title={plain}>
          <span className="sr-only">Waiting for you: </span>
          <InlinePlanMarkdown content={decision.question} />
        </span>
      </div>

      {/* Invisible, noninteractive copies use exactly the answer/ghost typography and padding, including the actual platform font. */}
      <div aria-hidden="true" className="pointer-events-none invisible absolute left-0 top-0 size-0 overflow-clip">
      <div ref={answerMeasure} className="flex w-max items-center">
        {options.map((option) => <span key={option} data-answer-width="" className={ANSWER_BUTTON}>{option}</span>)}
        <span data-ghost-width="" className={GHOST_BUTTON}>All answers…</span>
        <span data-ghost-width="" className={GHOST_BUTTON}>Other answer…</span>
        <span data-answer-gap="" className="w-1.5 shrink-0" />
      </div>
      </div>
      {/* The line takes 24 px of the card's height, but is 36 px tall (6 px pulled back above and below, into the question's line box and the card's padding), so that a
          28 px chip sits 2 px up into the question's line box and keeps 5 px under it in the tightest card (74), and a focus ring (2 px and 1 px offset) is whole inside the clip. Rendered measurements keep every shown button whole. */}
      <div ref={answerLine} className="-my-1.5 flex h-9 min-w-0 items-center gap-1.5">
        {displayError ? (
          <>
            <p role="alert" className="min-w-0 flex-1 truncate text-[13.5px] text-destructive" title={displayError}>{displayError}</p>
            <button type="button" onClick={() => { setAgain(true); dismissError(); }} className={GHOST_BUTTON}>Answer again</button>
          </>
        ) : fit.shown.length > 0 && (
          <div data-testid="decision-answers" className="-mx-1 min-w-0 overflow-clip px-1 py-1">
            <div role="group" aria-label="Suggested answers" className="flex w-max items-center gap-1.5">
              {fit.shown.map((option) => (
                <button key={option} type="button" disabled={saving} onClick={() => void submitAnswer(option, false, card.current)} className={ANSWER_BUTTON}>{option}</button>
              ))}
            </div>
          </div>
        )}
        <Dialog open={open} onOpenChange={(next) => { if (next) captureDialog(); setOpen(next); }}>
          <DialogTrigger render={<button type="button" data-testid="decision-more-answers" className={cn(GHOST_BUTTON, 'ml-auto')} aria-haspopup="dialog" />}>{fit.ghost}</DialogTrigger>
          <DialogPopup
            className="max-w-lg max-h-[min(85dvh,calc(100dvh-2rem))] overflow-y-auto [--decision-room:calc(min(85dvh,_100dvh_-_2rem)_-_11rem)]"
            bottomStickOnMobile={false}
            data-testid="decision-dialog"
            initialFocus={allAnswers ? question : input}
            onClick={(e) => e.stopPropagation()}
          >
            <DialogHeader className="shrink-0 pb-2">
              <DialogTitle className="text-sm font-semibold text-muted-foreground">Waits for you</DialogTitle>
              <DialogDescription className="sr-only">Answer this question with a suggestion or in your own words</DialogDescription>
            </DialogHeader>
            <div
              ref={questionRef}
              tabIndex={questionScrolls ? 0 : -1}
              data-testid="decision-question"
              aria-label={questionScrolls ? 'The question, scrolls' : undefined}
              className="shrink-0 select-text overflow-y-auto break-words px-6 pb-3 text-base font-medium leading-relaxed text-foreground outline-none [overflow-wrap:anywhere] max-h-[max(4.5rem,calc(var(--decision-room)_*_0.35))] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            ><InlinePlanMarkdown content={decision.question} /></div>
            {decision.detail && (
              <div
                tabIndex={0}
                aria-label="Decision details"
                data-testid="decision-detail"
                className="min-h-[4.5rem] min-w-0 shrink overflow-y-auto px-6 py-1 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              >
                <div className="board-text select-text min-w-0 [overflow-wrap:anywhere] text-sm leading-6 text-muted-foreground">
                  <ChatMarkdown content={decision.detail} compact />
                </div>
              </div>
            )}
            <div className={cn('shrink-0 space-y-3 px-6 pb-1', decision.detail && 'pt-3')}>
              {options.length > 0 && (
                <div ref={answersRef} tabIndex={answersScroll ? 0 : undefined} role="group" aria-label="All suggested answers" className="-m-0.5 flex max-h-[max(4rem,calc(var(--decision-room)_*_0.25))] flex-wrap gap-1.5 overflow-y-auto p-0.5 outline-none focus-visible:ring-2 focus-visible:ring-ring">
                  {options.map((option) => (
                    <button key={option} type="button" title={option} disabled={saving} onClick={() => void submitAnswer(option, true, card.current)} className={cn(ANSWER_BUTTON, 'h-auto min-h-7 max-w-full whitespace-normal break-words py-1 text-left [overflow-wrap:anywhere]')}>{option}</button>
                  ))}
                </div>
              )}
              <form aria-busy={saving} onSubmit={(e) => { e.preventDefault(); void submitAnswer(customAnswer, true, card.current); }} className="flex items-center gap-1.5">
                <input
                  ref={input}
                  type="text"
                  value={customAnswer}
                  readOnly={saving}
                  onChange={(e) => setCustomAnswer(e.target.value)}
                  placeholder="Your answer"
                  aria-label={`Your answer to ${plain}`}
                  className="h-8 min-w-0 flex-1 rounded border border-input bg-background px-2 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring read-only:opacity-50"
                />
                <Button type="submit" size="sm" disabled={saving || !customAnswer.trim()}>{saving ? 'Saving…' : 'Answer'}</Button>
              </form>
              {saving && <p role="status" className="text-sm text-muted-foreground">Saving…</p>}
              {displayError && <p role="alert" title={displayError} className="max-h-24 overflow-y-auto break-words text-sm text-destructive">{displayError}</p>}
            </div>
            <DialogFooter variant="bare" className="shrink-0 pt-3">
              <AskInCliButton question={decision.question} checkpoint={props.checkpoint} onAsk={() => setOpen(false)} />
              <DialogClose render={<Button type="button" variant="ghost" size="sm" />}>Close</DialogClose>
            </DialogFooter>
          </DialogPopup>
        </Dialog>
      </div>
    </li>
  );
}

/** The decision in a checkpoint's own frame (not inside an Area): the whole form on the card, in a list that scrolls. */
function FullDecisionCard(props: WaitingDecisionCardProps) {
  const { decision } = props;
  const { actions, options, customAnswer, setCustomAnswer, saving, displayError, submitAnswer } = useDecisionAnswer(props);

  return (
    <li
      tabIndex={-1}
      {...answerPressGuard}
      data-testid={`decision-card-${decision.key}`}
      className={cn('nodrag nopan outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 flex flex-col gap-2 p-2.5 text-foreground transition-colors', questionSurface())}
    >
      <div className="flex items-start gap-2">
        <CircleHelp aria-hidden="true" className="mt-0.5 size-3.5 shrink-0 text-info-foreground" />
        <span className="nodrag min-w-0 select-text text-[12.5px] font-medium leading-snug break-words [overflow-wrap:anywhere]" title={decision.question}>
          <span className="sr-only">Waiting for you: </span>
          <InlinePlanMarkdown content={decision.question} />
        </span>
      </div>

      {options.length > 0 && (
        <div role="group" aria-label="Suggested answers" className="flex flex-wrap gap-1.5 pl-5">
          {options.map((option) => (
            <button
              key={option}
              type="button"
              disabled={saving}
              onClick={() => void submitAnswer(option)}
              className={cn(chipClass(), 'text-[12.5px]')}
            >
              {option}
            </button>
          ))}
        </div>
      )}

      <form
        aria-busy={saving}
        onSubmit={(e) => {
          e.preventDefault();
          void submitAnswer(customAnswer);
        }}
        className="nodrag nopan flex items-center gap-1.5 pl-5"
      >
        <input
          type="text"
          value={customAnswer}
          disabled={saving}
          onChange={(e) => setCustomAnswer(e.target.value)}
          placeholder="Your answer"
          aria-label={`Your answer to ${decision.question.replace(/\*\*|`/g, '')}`}
          className="nodrag nopan h-7 min-w-0 flex-1 rounded border border-input bg-background/90 px-2 text-[12.5px] text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-ring disabled:opacity-50"
        />
        <button
          type="submit"
          disabled={saving || !customAnswer.trim()}
          className="nodrag nopan inline-flex h-7 shrink-0 items-center justify-center rounded bg-primary px-2.5 text-[12.5px] font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50 disabled:pointer-events-none transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1"
        >
          {saving ? 'Saving…' : 'Answer'}
        </button>
      </form>

      {displayError && (
        <p role="alert" className="pl-5 text-[12.5px] text-destructive">
          {displayError}
        </p>
      )}

      {actions?.askInCLI && !actions.readOnly && (
        <div className="flex justify-end pl-5">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              actions.askInCLI?.(askCard({ kind: 'question', question: decision.question, checkpoint: props.checkpoint }));
            }}
            className="btn-ask-card nodrag nopan inline-flex h-6 min-h-[24px] items-center gap-1 rounded px-2 text-[12px] text-muted-foreground hover:text-foreground hover:bg-background/80 transition-colors cursor-pointer"
            title={`Ask about "${decision.question.replace(/[*_`#]/g, '').trim() || decision.question}" in CLI`}
          >
            <span>Ask in CLI</span>
            <span aria-hidden="true">↗</span>
          </button>
        </div>
      )}
    </li>
  );
}


function WaitingDecisionCard(props: WaitingDecisionCardProps) {
  return props.width !== undefined ? <CompactDecisionCard {...props} /> : <FullDecisionCard {...props} />;
}

function CheckpointCheckFooter({ data, cpKey }: { data: CheckpointData; cpKey: string }) {
  const actions = useContext(BoardActionsContext);
  const isBusy = Boolean(cpKey && actions?.busyStepKeys?.has(cpKey));
  const checkError = cpKey ? actions?.stepErrors?.[cpKey] : undefined;
  const statusText = checkError ?? (data.proof?.canProgress
    ? (data.proof.lastVerificationSha ? `Check passed on ${data.proof.lastVerificationSha.slice(0, 7)}` : 'Check passed')
    : data.proof ? 'Check failed' : 'Check configured');
  return (
    <footer className="mt-auto flex items-center justify-between gap-2 border-t border-border/60 bg-muted/20 px-3 py-1.5">
      <span
        className={cn('truncate text-[13.5px] leading-[18px]', checkError ? 'text-destructive font-medium' : 'text-muted-foreground')}
        role={checkError ? 'alert' : undefined}
        title={checkError ?? (typeof data.check === 'string' ? data.check : undefined)}
      >
        {statusText}
      </span>
      <button
        type="button"
        data-testid={`run-check-${cpKey}`}
        disabled={!actions?.runCheck || isBusy || Boolean(actions?.readOnly)}
        onClick={(e) => {
          e.stopPropagation();
          if (actions?.runCheck && cpKey && !isBusy) {
            void actions.runCheck(cpKey);
          }
        }}
        className={cn(
          'nodrag nopan inline-flex min-h-6 items-center gap-1 rounded border border-border/80 bg-background px-2 py-0.5 text-[13.5px] leading-4 font-medium text-foreground hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 transition-colors',
          !isBusy && actions?.runCheck && 'cursor-pointer'
        )}
      >
        <ShieldCheck className="size-3.5" />
        <span>{isBusy ? 'Checking…' : 'Run check'}</span>
      </button>
    </footer>
  );
}

function useDecisionNotice() {
  const [lost, setLost] = useState(0);
  const onLost = useCallback(() => setLost((count) => count + 1), []);
  useEffect(() => {
    if (!lost) return;
    const timer = window.setTimeout(() => setLost(0), 8000);
    return () => window.clearTimeout(timer);
  }, [lost]);
  return { lost, onLost };
}

const DecisionNoticeContext = createContext<ReturnType<typeof useDecisionNotice> | null>(null);

/** Keep the notice when a live question edit replaces the story entry and its waiting frame. */
export function DecisionNoticeScope({ children }: { children: ReactNode }) {
  const notice = useDecisionNotice();
  return <DecisionNoticeContext value={notice}>{children}</DecisionNoticeContext>;
}

/** The waiting decisions in an Area, with paging controls when there are more. */
function WaitingFrame({ id, data, border, titleId, width }: { id?: string; data: CheckpointData; border: string; titleId: string; width?: number }) {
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

  const frame = useRef<HTMLElement>(null);
  const localNotice = useDecisionNotice();
  const { lost, onLost } = useContext(DecisionNoticeContext) ?? localNotice;
  useEffect(() => {
    if (!lost) return;
    let frames = 0;
    let request: number;
    const attempt = () => {
      const active = document.activeElement;
      if (active && active !== document.body && active.isConnected && !document.querySelector('[data-testid="decision-dialog"]')) return;
      frames += 1;
      const target = frame.current?.querySelector<HTMLElement>('[data-testid^="decision-card-"]') ?? frame.current;
      if (target?.isConnected) target.focus({ preventScroll: true });
      else if (frames < 20) request = requestAnimationFrame(attempt);
    };
    request = requestAnimationFrame(() => { request = requestAnimationFrame(attempt); });
    return () => cancelAnimationFrame(request);
  }, [lost]);

  const expanded = data.waitingExpanded === true;
  // A paged frame has its pager on the header line, at the right: the header keeps that room, and a notice that does not fit in what is left goes on a line of its own.
  const paged = expanded && data.moreWaiting > 0;
  const pagerRoom = paged ? ROW_SIZE.pager + ROW_SIZE.gap + 4 : 0;
  const noticeApart = lost > 0 && paged && (width ?? ROW_SIZE.decisionWidth) < 540;
  const notice = <p role="status" title="The question changed in the plan; your answer was not sent." className={cn('min-w-0 break-words text-[13.5px] leading-[14px] text-muted-foreground', noticeApart ? 'shrink-0 px-3 pb-0.5' : 'ml-1 flex-1')}>Question changed; answer not sent</p>;
  const cpKey = data.checkpointKey ?? (id ? id.replace(/^area:checkpoint:|^checkpoint:/, '') : undefined);

  return <article ref={frame} tabIndex={-1} aria-labelledby={titleId} className={cn('flex h-full w-full flex-col overflow-hidden text-card-foreground', data.waiting.length > 0 ? questionSurface() : cn('rounded-card border bg-card', border))}>
    <Anchors />
    <header className="flex h-8 shrink-0 items-center gap-1.5 px-3 pt-1" style={pagerRoom ? { paddingRight: pagerRoom } : undefined}>
      {data.waiting.length > 0 ? (
        <>
          <span aria-hidden="true" className="size-2 rounded-full bg-info-foreground" />
          <h2 id={titleId} className="shrink-0 whitespace-nowrap text-[13.5px] font-semibold leading-5 text-foreground">Waits for you</h2>
        </>
      ) : (
        <>
          <ShieldCheck aria-hidden="true" className="size-3.5 text-muted-foreground" />
          <h2 id={titleId} className="shrink-0 whitespace-nowrap text-[13px] font-semibold leading-5 text-foreground">Check</h2>
        </>
      )}
      {lost > 0 && !noticeApart && notice}
    </header>
    {noticeApart && notice}
    {data.waiting.length > 0 && (
      <ul aria-label="Decisions waiting for you" className={cn('flex min-h-0 flex-1 flex-col gap-2 px-2.5', noticeApart ? 'pb-2' : 'pb-4')}>
        {data.waiting.map((decision) => (
          <WaitingDecisionCard key={decision.key} decision={decision} onAnswer={handleAnswer} onLost={onLost} width={width ?? ROW_SIZE.decisionWidth} checkpoint={data.kind === 'checkpoint' ? data.title : undefined} />
        ))}
      </ul>
    )}
    {(data.moreWaiting > 0 || expanded) && <button
      type="button" data-row-control={data.rowId} aria-expanded={expanded} disabled={!actions} onClick={() => data.rowId && actions?.toggleRow?.(data.rowId)}
      aria-label={expanded ? 'Show fewer decisions waiting for you' : `Show ${data.moreWaiting} more decisions waiting for you`}
      className="board-row-control nodrag nopan flex shrink-0 items-center justify-center border-t border-border/60 px-3 text-[13.5px] font-medium text-foreground hover:bg-accent/40" style={{ height: BOARD_SIZE.moreRow + 6 }}
    >{expanded ? 'Show fewer' : `+${data.moreWaiting} more`}</button>}
    {data.check && !data.done && cpKey && (
      <CheckpointCheckFooter data={data} cpKey={cpKey} />
    )}
  </article>;
}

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

/** The title row of a card that opens: the whole row is the button, and a small icon at its end says where it opens. */
const OPENER = 'nodrag nopan select-text flex h-5 w-full items-center gap-1.5 rounded-sm text-left outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none';

/**
 * A source document: its role and status, and the first lines of its summary. A superseded one recedes but keeps its status.
 * Its title row opens it in the reader beside the board; a document that is a link opens on the web, in a new tab.
 */
export function BoardDocument({ id, data }: NodeProps<DocumentNode>) {
  const titleId = useId();
  const actions = useContext(BoardActionsContext);
  const reading = useContext(BoardReadingContext) === id;
  const web = data.url ? classifyMarkdownLink(data.url) : undefined;
  const href = web?.kind === 'external' && !web.href.startsWith('mailto:') ? web.href : undefined;
  const icon = <FileText aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />;
  const title = (
    <span id={titleId} className={cn('nodrag select-text min-w-0 flex-1 truncate text-sm font-semibold inline-flex items-center gap-1.5', data.dimmed ? 'text-muted-foreground' : 'text-foreground')} title={data.title}>
      {data.fresh && (
        <>
          <FreshDot />
          <span className="sr-only">New since you looked. </span>
        </>
      )}
      <span className="truncate">{data.title}</span>
    </span>
  );
  if (data.compact) {
    const opens = Boolean(actions && data.filename) || Boolean(href);
    return <article
      tabIndex={-1} aria-labelledby={titleId} aria-current={reading ? 'true' : undefined}
      onClick={opens ? (event) => brickPress(event, (card) => firstControl(card)) : undefined}
      className={cn('relative flex h-full w-full flex-col justify-between overflow-hidden rounded-lg border px-3 py-2 shadow-xs', CARD_FOCUS, opens && BRICK,
        data.dimmed ? 'border-dashed border-border bg-muted text-muted-foreground' : 'border-border bg-card text-card-foreground', reading && 'ring-2 ring-primary')}
    >
      <Anchors />
      {data.fresh && <span aria-hidden="true" className="board-fresh" />}
      {data.filename
        ? <button type="button" data-card-main className={TITLE_BUTTON} aria-label={`Open ${data.title}`} disabled={!actions}
          onClick={(event) => { if (!hasDragSelection(event.currentTarget, event)) actions?.openInReader({ path: data.filename!, title: data.title, card: id, source: data.sourceId }, event.currentTarget); }}
        >{icon}{title}</button>
        : href
          ? <a href={href} target="_blank" rel="noopener noreferrer" data-card-main className={TITLE_BUTTON} aria-label={`Open ${data.title} (opens outside the app)`} onClick={(event) => { if (hasDragSelection(event.currentTarget, event)) event.preventDefault(); }}>
            {icon}{title}<ExternalLink aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
          </a>
          : <div className="flex h-5 items-center gap-1.5">{icon}{title}</div>}
      <div className="flex h-[20px] items-center gap-1.5">
        <Badge variant="outline">{ROLE_LABEL[data.role] ?? data.role}</Badge>
        <Badge variant={STATUS_BADGE[data.status] ?? 'outline'}>{STATUS_LABEL[data.status] ?? data.status}</Badge>
      </div>
      <p className="nodrag select-text line-clamp-1 text-[13px] leading-[17px] text-muted-foreground">{data.summary}</p>
    </article>;
  }
  return <article
    tabIndex={-1}
    aria-labelledby={titleId} aria-current={reading ? 'true' : undefined}
    className={cn('relative flex h-full w-full flex-col gap-1.5 overflow-hidden rounded-lg border px-3 py-2.5 shadow-xs',
      data.dimmed ? 'border-dashed border-border bg-muted text-muted-foreground' : 'border-border bg-card text-card-foreground', reading && 'ring-2 ring-primary')}
  >
    <Anchors />
    {data.fresh && <span aria-hidden="true" className="board-fresh" />}
    {data.filename
      ? <button
        type="button" className={OPENER} aria-label={`Open ${data.title}`} disabled={!actions}
        onClick={(event) => { if (!hasDragSelection(event.currentTarget, event)) actions?.openInReader({ path: data.filename!, title: data.title, card: id, source: data.sourceId }, event.currentTarget); }}
      >{icon}{title}<PanelRightOpen aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" /></button>
      : href
        ? <a href={href} target="_blank" rel="noopener noreferrer" className={OPENER} aria-label={`Open ${data.title} (opens outside the app)`} onClick={(event) => { if (hasDragSelection(event.currentTarget, event)) event.preventDefault(); }}>
          {icon}{title}<ExternalLink aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
        </a>
        : <div className="flex h-5 items-center gap-1.5">{icon}{title}</div>}
    <div className="flex h-[18px] items-center gap-1.5">
      <Badge variant="outline">{ROLE_LABEL[data.role] ?? data.role}</Badge>
      <Badge variant={STATUS_BADGE[data.status] ?? 'outline'}>{STATUS_LABEL[data.status] ?? data.status}</Badge>
    </div>
    <p className="nodrag select-text line-clamp-3 text-xs leading-[18px] text-muted-foreground">{data.summary}</p>
  </article>;
}

/**
 * "1 note" on a commit card: the notes an AI left on that commit. Its own button (the card is not one), it opens Review on the commit with
 * the notes in view. Nothing is drawn for a commit without notes.
 */
export function CommitNoteMarker({ id, subject, commit }: { id: string; subject: string; commit: { repo: string; sha: string } | null }) {
  const notes = useContext(CommitNotesContext);
  const actions = useContext(BoardActionsContext);
  if (!commit) return null;
  const mine = notesOfCommit(notes, commit.repo, commit.sha);
  const latest = mine[0];
  if (!latest) return null;
  const text = noteCountText(mine.length);
  const look = 'inline-flex h-6 min-h-6 shrink-0 items-center gap-1 rounded px-1.5 -my-0.5 text-xs font-medium whitespace-nowrap text-violet-700 dark:text-violet-300';
  if (!actions) return <span data-testid="commit-note-marker" title={latest.title} className={look}><StickyNote aria-hidden="true" className="size-3" />{text}</span>;
  return (
    <button
      type="button"
      data-testid="commit-note-marker"
      title={latest.title}
      aria-label={`${text}: ${latest.title}. Open in Review`}
      onClick={(event) => {
        event.stopPropagation();
        requestNotesView(commit.repo, commit.sha);
        actions.openInReader({ path: `${commit.repo} · ${commit.sha}`, title: subject, card: id, commit }, event.currentTarget);
      }}
      className={cn(look, 'nodrag nopan cursor-pointer hover:bg-violet-500/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring')}
    >
      <StickyNote aria-hidden="true" className="size-3" />{text}
    </button>
  );
}

/** One commit: its short sha, who made it and when, and its subject. */
export function BoardCommit({ id, data }: NodeProps<CommitNode>) {
  const shaId = useId();
  const ago = agoText(data.at);
  const actions = useContext(BoardActionsContext);
  const reading = useContext(BoardReadingContext) === id;
  const commit = parseCommitNodeId(id);
  const opens = Boolean(actions && commit);

  const openCommit = (button: HTMLElement) => {
    if (!commit) return;
    actions?.openInReader({ path: `${commit.repo} · ${data.sha}`, title: data.subject, card: id, commit }, button);
  };

  const onSubjectClick = (event: MouseEvent<HTMLButtonElement>) => {
    if (hasDragSelection(event.currentTarget, event)) return;
    openCommit(event.currentTarget);
  };

  if (data.compact) {
    return <article
      tabIndex={-1}
      aria-labelledby={shaId}
      aria-current={reading ? 'true' : undefined}
      onClick={opens ? (event) => brickPress(event, (card) => firstControl(card)) : undefined}
      className={cn('group relative flex h-full w-full flex-col justify-center gap-1 overflow-hidden rounded-lg border border-border bg-card px-3 py-2 text-card-foreground shadow-xs', CARD_FOCUS, opens && BRICK, reading && 'ring-2 ring-primary')}
    >
      <Anchors />
      {data.fresh && <span aria-hidden="true" className="board-fresh" />}
      <div className="flex h-5 items-center gap-2 text-[13px]">
        <GitCommitHorizontal aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
        <code id={shaId} className="nodrag select-text shrink-0 font-mono text-primary">{data.sha}</code>
        {data.fresh && (
          <>
            <FreshDot />
            <span className="sr-only">New since you looked. </span>
          </>
        )}
        <span className="nodrag select-text min-w-0 flex-1 truncate text-muted-foreground" title={data.author}>{data.author}</span>
        {ago && <time dateTime={data.at} className="shrink-0 whitespace-nowrap text-muted-foreground">{ago}</time>}
        <CommitNoteMarker id={id} subject={data.subject} commit={commit} />
      </div>
      {commit ? (
        <button
          type="button"
          data-card-main
          aria-label={`Open ${data.subject}`}
          disabled={!actions}
          onClick={onSubjectClick}
          className="nodrag nopan select-text block w-full min-w-0 rounded-sm text-left outline-hidden hover:underline disabled:pointer-events-none"
        >
          <span className="nodrag select-text line-clamp-2 text-[13px] leading-[17px] text-foreground" title={data.subject}>{data.subject}</span>
        </button>
      ) : (
        <p className="nodrag select-text line-clamp-2 text-[13px] leading-[17px] text-foreground" title={data.subject}>{data.subject}</p>
      )}
      {data.pictures && data.pictures.length > 0 && actions && (
        <div className="flex items-center gap-1.5 overflow-hidden pt-0.5">
          {data.pictures.map((pic) => (
            <button
              key={pic.path}
              type="button"
              className="cursor-pointer rounded border border-border/40 p-0 overflow-hidden hover:opacity-80 focus-visible:outline-2 focus-visible:outline-ring"
              title={`View picture: ${pic.title}`}
              aria-label={`View picture: ${pic.title}`}
              onClick={(e) => {
                e.stopPropagation();
                actions.openInReader({ path: pic.path, title: pic.title || pic.path }, e.currentTarget);
              }}
            >
              <img
                src={pictureSrc(actions, pic.path)}
                alt=""
                aria-hidden="true"
                loading="lazy"
                className="h-6 w-9 shrink-0 object-cover bg-muted/20"
                onError={(e) => {
                  e.currentTarget.style.display = 'none';
                }}
              />
            </button>
          ))}
          <span className="truncate font-mono text-[12px] text-muted-foreground">
            {data.pictures.length} {data.pictures.length === 1 ? 'pic' : 'pics'}
          </span>
        </div>
      )}
      <AskCompact card={{ kind: 'commit', sha: data.sha, subject: data.subject, repo: commit?.repo }} label={`commit ${data.sha}`} className="bottom-1 right-1" />
    </article>;
  }
  return <article
    tabIndex={-1}
    aria-labelledby={shaId}
    aria-current={reading ? 'true' : undefined}
    className={cn('relative flex h-full w-full flex-col gap-1 overflow-hidden rounded-lg border border-border bg-card px-3 py-2.5 text-card-foreground shadow-xs', reading && 'ring-2 ring-primary')}
  >
    <Anchors />
    {data.fresh && <span aria-hidden="true" className="board-fresh" />}
    <div className="flex h-4 items-center justify-between gap-2 text-xs">
      <div className="flex min-w-0 flex-1 items-center gap-1.5">
        <GitCommitHorizontal aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
        <code id={shaId} className="nodrag select-text shrink-0 font-mono text-primary font-medium">{data.sha}</code>
        {data.fresh && (
          <>
            <FreshDot />
            <span className="sr-only">New since you looked. </span>
          </>
        )}
        <span className="nodrag select-text min-w-0 flex-1 truncate text-muted-foreground" title={data.author}>{data.author}</span>
        {ago && <time dateTime={data.at} className="shrink-0 whitespace-nowrap text-muted-foreground">{ago}</time>}
        <CommitNoteMarker id={id} subject={data.subject} commit={commit} />
      </div>
      {/* The leading commit icon and the sha say "commit" to the eye; the word is for screen readers (a visible label did not fit the 246 px row beside the note marker). */}
      <span className="sr-only">commit</span>
    </div>
    {commit ? (
      <button
        type="button"
        data-card-main
        aria-label={`Open ${data.subject}`}
        disabled={!actions}
        onClick={onSubjectClick}
        className="nodrag nopan select-text block w-full min-w-0 rounded-sm text-left outline-hidden hover:underline focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none"
      >
        <span className="nodrag select-text line-clamp-2 text-sm leading-[18px] text-foreground" title={data.subject}>{data.subject}</span>
      </button>
    ) : (
      <p className="nodrag select-text line-clamp-2 text-sm leading-[18px] text-foreground" title={data.subject}>{data.subject}</p>
    )}
    {data.pictures && data.pictures.length > 0 && actions && (
      <div className="flex items-center gap-1.5 overflow-hidden pt-1">
        {data.pictures.map((pic) => (
          <button
            key={pic.path}
            type="button"
            className="cursor-pointer rounded border border-border/40 p-0 overflow-hidden hover:opacity-80 focus-visible:outline-2 focus-visible:outline-ring"
            title={`View picture: ${pic.title}`}
            aria-label={`View picture: ${pic.title}`}
            onClick={(e) => {
              e.stopPropagation();
              actions.openInReader({ path: pic.path, title: pic.title || pic.path }, e.currentTarget);
            }}
          >
            <img
              src={pictureSrc(actions, pic.path)}
              alt=""
              aria-hidden="true"
              title={pic.title}
              loading="lazy"
              className="h-7 w-11 shrink-0 object-cover bg-muted/20"
              onError={(e) => {
                e.currentTarget.style.display = 'none';
              }}
            />
          </button>
        ))}
        <span className="truncate text-xs text-muted-foreground">
          {data.pictures.length} {data.pictures.length === 1 ? 'picture' : 'pictures'}
        </span>
      </div>
    )}
    {actions?.askInCLI && !actions.readOnly && (
      <div className="flex justify-end pt-1 border-t border-border/40">
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            actions.askInCLI?.(askCard({ kind: 'commit', sha: data.sha, subject: data.subject, repo: commit?.repo }));
          }}
          className="btn-ask-card nodrag nopan inline-flex h-6 min-h-[24px] items-center gap-1 rounded border border-border/80 px-2 text-[11.5px] font-medium text-primary hover:border-primary/50 hover:bg-primary/10 transition-colors cursor-pointer"
          title={`Ask about commit ${data.sha} in CLI`}
        >
          <span>Ask in CLI</span>
          <span aria-hidden="true">↗</span>
        </button>
      </div>
    )}
  </article>;
}

/**
 * The work in a repository that is not committed yet, first in its commits row. It is the size of a commit card and, like one,
 * the whole card is one press: it opens the Code window on the first changed file. No sha: it is not a commit.
 */
export function BoardUncommitted({ id, data }: NodeProps<UncommittedNode>) {
  const titleId = useId();
  const actions = useContext(BoardActionsContext);
  const opens = Boolean(actions);
  const open = (button: HTMLElement) => {
    openCodeWindow(actions!.workspaceId, { opener: button, area: actions?.activeAreaTitle, file: { repoName: data.repoName, repoPath: data.repoPath, file: data.firstFile } });
  };
  return <article
    tabIndex={-1}
    data-uncommitted={id}
    aria-labelledby={titleId}
    onClick={opens ? (event) => brickPress(event, (card) => firstControl(card)) : undefined}
    className={cn('relative flex h-full w-full flex-col justify-center gap-1 overflow-hidden rounded-lg border border-dashed border-primary/50 bg-card px-3 py-2 text-card-foreground shadow-xs', CARD_FOCUS, opens && BRICK)}
  >
    <Anchors />
    <div className="flex h-5 items-center gap-2 text-[13px]">
      <GitCompare aria-hidden="true" className="size-3.5 shrink-0 text-primary" />
      <button
        type="button"
        id={titleId}
        data-card-main
        aria-label={`Open ${data.title} in Review`}
        disabled={!opens}
        onClick={(event) => { if (!hasDragSelection(event.currentTarget, event)) open(event.currentTarget); }}
        className="nodrag nopan select-text min-w-0 truncate rounded-sm text-left font-medium text-foreground outline-hidden hover:underline disabled:pointer-events-none"
      >{data.title}</button>
      {data.numbers && (
        <span className="ml-auto shrink-0 font-mono text-[12px] tabular-nums">
          <span className="text-success-foreground">{data.numbers.split(' ')[0]}</span>{' '}<span className="text-destructive-foreground">{data.numbers.split(' ')[1]}</span>
        </span>
      )}
    </div>
    <p className="nodrag select-text truncate font-mono text-[12px] leading-4 text-muted-foreground" title={data.names.join(', ')}>{data.names.join(', ')}</p>
  </article>;
}

/** Stands in a lane that has nothing in it, so the gap is explained and not mistaken for something that failed to load. */
export function BoardPlaceholder({ data }: NodeProps<PlaceholderNode>) {
  return <p className={cn('nodrag select-text flex h-full w-full items-center overflow-hidden rounded-lg border border-dashed border-border bg-card/60 px-3 text-muted-foreground', data.compact ? 'text-[13px] leading-[17px]' : 'text-xs leading-4')}>{data.text}</p>;
}

// ─── Cards ──────────────────────────────────────────────────────────────────

const ANSWER_CARD = 'group relative flex h-full w-full flex-col overflow-hidden rounded-xl border border-border bg-card text-card-foreground shadow-xs transition-all duration-150 hover:-translate-y-0.5 hover:shadow-md hover:border-border/80';
const ANSWER_MAIN = 'nodrag nopan select-text flex h-full w-full min-w-0 flex-col gap-1 px-3 py-2 text-left outline-hidden cursor-pointer';

/** The status line of a code card: what the check found, with a mark that does not rely on colour. */
function CodeStatusLine({ data, id }: { data: Extract<AnswerCardData, { variant: 'code' }>; id: string }) {
  const status = codeStatus(data.check, data.where);
  if (!status) return null;
  const Mark = status.tone === 'ok' ? Check : status.tone === 'warn' ? TriangleAlert : CircleHelp;
  return (
    <span className="flex shrink-0 flex-col">
      <span id={id} data-status={data.check.status} className={cn('flex h-[18px] items-center gap-1 text-[12px] font-medium leading-4', status.tone === 'ok' ? 'text-state-done' : status.tone === 'warn' ? 'text-warning-foreground' : 'text-muted-foreground')}>
        <Mark aria-hidden="true" className="size-3.5 shrink-0" />
        {status.label}
      </span>
      {status.hint && <span className="truncate text-[12px] leading-4 text-muted-foreground" title={status.hint}>{status.hint}</span>}
    </span>
  );
}

/** What the compare view says when a refresh has turned the check into something else, by what it now is. */
function compareWords(status: string): string {
  switch (status) {
    case 'gone': return 'The file is gone.';
    case 'unreadable': return 'The file can no longer be read.';
    case 'not-in-workspace': return 'The file is no longer in this workspace.';
    default: return 'The copy matches the file again.';
  }
}

/** The file a code card opens in the Code window, and at which line; null when it names none. */
// eslint-disable-next-line react-refresh/only-export-components -- the answer document opens the same file as the code card
export function codeTarget(data: Extract<AnswerCardData, { variant: 'code' }>) {
  const line = codeOpenLine(data);
  return data.file ? { ...(data.repo && data.repoPath ? { repo: { name: data.repo, path: data.repoPath } } : {}), file: data.file, ...(line ? { line } : {}) } : null;
}

/** The copy as the answer has it beside the same lines now, with the lines that differ marked. */
export function CompareCode({ data }: { data: Extract<AnswerCardData, { variant: 'code' }> }) {
  const before = data.copy.split('\n');
  if (data.check.status !== 'changed') return <p className="text-sm text-muted-foreground">{compareWords(data.check.status)}</p>;
  const nowText = data.check.current ?? '';
  const after = nowText === '' ? [] : nowText.split('\n');
  const marks = differingLines(before, after);
  const start = data.start ?? 1;
  const column = (title: string, lines: string[], differs: boolean[], sign: string, empty: string) => (
    <section className="min-w-0 flex-1" aria-label={title}>
      <h3 className="mb-1 text-[12px] font-semibold text-muted-foreground">{title}</h3>
      <div className="max-h-[50vh] overflow-auto rounded-md border border-border bg-muted/30 py-1 font-mono text-[12px] leading-4">
        {lines.length === 0 && <p className="px-2 font-sans text-muted-foreground">{empty}</p>}
        {lines.map((line, index) => (
          <div key={index} data-differs={differs[index] ? 'true' : undefined} className={cn('flex gap-2 px-2', differs[index] && (sign === '-' ? 'bg-destructive/10' : 'bg-success/10'))}>
            <span aria-hidden="true" className="w-8 shrink-0 select-none text-right text-muted-foreground tabular-nums">{start + index}</span>
            <span aria-hidden="true" className="w-3 shrink-0 select-none text-muted-foreground">{differs[index] ? sign : ''}</span>
            <span className="min-w-0 whitespace-pre-wrap break-all">{line === '' ? ' ' : line}</span>
          </div>
        ))}
      </div>
    </section>
  );
  return (
    <div className="@container">
    <div className="flex flex-col gap-3 @[44rem]:flex-row">
      {column('In the answer', before, marks.before, '-', 'Nothing')}
      {column('Now', after, marks.after, '+', 'Those lines are no longer in the file.')}
    </div>
    </div>
  );
}

/**
 * A card of an answer in the Questions space: text, a copied block of code with the check of its place, a picture, or a diagram.
 * The whole card is its one button, named by what it opens: the reader (at the part's heading), the picture, the real file in the
 * Code window, or, when the copy no longer matches, a view that shows the copy beside the lines now.
 */
export function BoardAnswerCard({ id, data }: NodeProps<AnswerNode>) {
  const actions = useContext(BoardActionsContext);
  const reading = useContext(BoardReadingContext) === id;
  const titleId = useId();
  const statusId = useId();
  const main = useRef<HTMLButtonElement>(null);
  const [broken, setBroken] = useState<string | null>(null);
  const [compare, setCompare] = useState(false);
  // The view closed on a card that no longer says "Changed since": its button is a new one, so the keyboard is given to it
  const compareWasOpen = useRef(false);
  const stillChanged = data.variant === 'code' && data.check.status === 'changed';
  // "Open the file" from a view that no longer shows a change: the Code window is opened once the card's new button is there, so that is its opener
  const openAfter = useRef(false);
  useEffect(() => {
    if (compareWasOpen.current && !compare && !stillChanged) {
      main.current?.focus();
      if (openAfter.current && data.variant === 'code') {
        openAfter.current = false;
        const again = codeTarget(data);
        if (again) actions?.openCode?.(again, main.current);
      }
    }
    compareWasOpen.current = compare;
  }, [compare, stillChanged, data, actions]);
  const readAnswer = (event: MouseEvent<HTMLElement>) => actions?.openInReader({ path: data.path, title: data.question, card: id, ...(data.heading ? { heading: data.heading } : {}) }, event.currentTarget);
  const frame = (label: string, describedBy: string | undefined, content: ReactNode, press: ((event: MouseEvent<HTMLElement>) => void) | null, extra?: ReactNode) => (
    <article
      aria-labelledby={titleId}
      aria-describedby={describedBy}
      aria-current={reading ? 'true' : undefined}
      data-answer-card={data.variant}
      onClick={actions ? (event) => brickPress(event, (card) => firstControl(card, '[data-card-main]')) : undefined}
      className={cn(ANSWER_CARD, CARD_FOCUS, actions && BRICK, reading && 'ring-2 ring-primary')}
    >
      <Anchors />
      {actions && press ? (
        <button ref={main} type="button" data-card-main aria-label={label} onClick={(event) => { if (!hasDragSelection(event.currentTarget, event)) press(event); }} className={ANSWER_MAIN}>{content}</button>
      ) : (
        <div className={ANSWER_MAIN}>{content}</div>
      )}
      {extra}
    </article>
  );

  if (data.variant === 'text') {
    return frame(`Read ${data.title}`, undefined, <>
      <span id={titleId} className="sr-only">{data.title}</span>
      <span className="nodrag select-text line-clamp-5 break-words text-[13px] leading-[18px] text-foreground">{readableText(data.text)}</span>
    </>, readAnswer);
  }

  if (data.variant === 'diagram') {
    return frame('Read the diagram', undefined, <>
      <span id={titleId} className="truncate text-[12px] font-semibold uppercase leading-4 tracking-wide text-muted-foreground">Diagram</span>
      <Diagram source={data.source} card cardZoom={READABLE_ZOOM} />
    </>, readAnswer);
  }

  if (data.variant === 'picture') {
    const shown = data.src && broken !== data.src && actions;
    if (!shown) {
      return frame(`Read ${data.title}`, undefined, <>
        <span id={titleId} className="truncate text-[12px] font-semibold uppercase leading-4 tracking-wide text-muted-foreground">Picture</span>
        <span role="status" className="flex flex-1 items-center break-all text-[13px] leading-[18px] text-muted-foreground">Picture not found: {data.rawPath}</span>
      </>, readAnswer);
    }
    return frame(`Open ${data.title}`, undefined, <>
      <span className="relative min-h-0 w-full flex-1 overflow-hidden rounded-md border border-border/60 bg-black/40">
        <img
          src={pictureSrc(actions, data.src!)}
          alt=""
          loading="lazy"
          decoding="async"
          draggable={false}
          onError={() => setBroken(data.src)}
          className="size-full object-cover"
        />
      </span>
      <span id={titleId} className="nodrag select-text truncate text-[12.5px] leading-4 text-foreground">{data.title}</span>
    </>, (event) => actions.openInReader({ path: data.src!, title: data.title, card: id }, event.currentTarget));
  }

  // Code
  const status = codeStatus(data.check, data.where);
  const head = codeHeadParts(data, data.check);
  const lines = data.copy.split('\n').slice(0, status?.hint ? 2 : 3).join('\n');
  const content = (
    <>
      <span id={titleId} className="nodrag select-text flex min-w-0 font-mono text-[12px] font-medium leading-[18px] text-foreground" title={data.title}>
        {/* A long place is cut at its start, so the file's name and the lines always show */}
        <span className="min-w-0 truncate" style={{ direction: 'rtl', textAlign: 'left' }}>{head.name}</span>
        <span className="shrink-0 whitespace-pre">{head.lines}</span>
      </span>
      <pre className={cn('nodrag select-text overflow-hidden whitespace-pre font-mono text-[12px] leading-4 text-muted-foreground', status?.hint ? 'h-8' : 'h-12')}>{lines === '' ? ' ' : lines}</pre>
      <CodeStatusLine data={data} id={statusId} />
    </>
  );
  const label = `${data.title}${status ? `, ${status.label}` : ''}`;
  const target = codeTarget(data);
  // Drawn while the view is open, whatever the check now says: a refresh must not close it or drop the keyboard
  if ((data.check.status === 'changed' || compare) && target && actions) {
    return (
      <article
        aria-labelledby={titleId}
        aria-describedby={statusId}
        data-answer-card="code"
        onClick={(event) => brickPress(event, (card) => firstControl(card, '[data-card-main]'))}
        className={cn(ANSWER_CARD, CARD_FOCUS, BRICK, 'border-warning/50')}
      >
        <Anchors />
        <Dialog open={compare} onOpenChange={(next) => { if (next && hasDragSelection(main.current)) return; setCompare(next); }}>
          <DialogTrigger render={<button ref={main} type="button" data-card-main aria-label={`Compare ${label}`} className={ANSWER_MAIN} onClick={(event) => { if (hasDragSelection(event.currentTarget, event)) { event.preventDefault(); return; } event.stopPropagation(); }} />}>
            {content}
          </DialogTrigger>
          <DialogPopup className="max-w-5xl" data-testid="answer-compare">
            <DialogHeader>
              <DialogTitle className="font-mono text-sm font-semibold">{data.title}</DialogTitle>
              <DialogDescription>{data.check.status === 'changed' ? 'The copy in the answer no longer matches the file. Lines that differ are marked.' : 'The file has changed since this view was opened.'}</DialogDescription>
            </DialogHeader>
            <DialogPanel><CompareCode data={data} /></DialogPanel>
            <DialogFooter variant="bare">
              {(data.check.status === 'changed' || data.check.status === 'matches' || data.check.status === 'moved') && (
                <Button
                  type="button" size="sm" variant="outline" data-testid="answer-open-file"
                  onClick={() => {
                    if (data.check.status === 'changed') { setCompare(false); actions.openCode?.(target, main.current); } else { openAfter.current = true; setCompare(false); }
                  }}
                >Open the file</Button>
              )}
              <DialogClose render={<Button type="button" variant="ghost" size="sm" />}>Close</DialogClose>
            </DialogFooter>
          </DialogPopup>
        </Dialog>
      </article>
    );
  }
  const opens = (data.check.status === 'matches' || data.check.status === 'moved') && target;
  return frame(
    opens ? `Open ${label}` : `Read ${label}`,
    status ? statusId : undefined,
    content,
    opens ? (event) => actions?.openCode?.(target, event.currentTarget) : readAnswer,
  );
}

/** How far an Area is, as words: "82 of 166 steps", for the plan's own steps as for a checkpoint's. */
const areaSteps = (data: AreaData) => stepsText(data);

/** What names an Area to those who cannot see it: its title, its state, its steps, what waits, what it holds and any problem. */
function areaLabel(data: AreaData, hiddenSubtitle?: string): string {
  const counts = areaCounts(data);
  return summaryLabel([
    data.title,
    data.done ? 'done' : data.current ? areaFocusWord(data).toLowerCase() : data.kind === 'checkpoint' ? 'not done' : undefined,
    !isStepless(data.kind) ? areaSteps(data).toLowerCase() : undefined,
    data.waitingCount > 0 ? (data.waitingCount === 1 ? 'waits for you' : `${data.waitingCount} wait for you`) : undefined,
    counts.length > 0 ? counts.join(', ') : undefined,
    data.warning?.toLowerCase(),
    hiddenSubtitle,
  ]);
}

/** What the card's text is, at 13.5 px so that it is still 12 px at the least zoom of the overview (0.9). */
const AREA_TEXT = 'text-[13.5px] leading-4 text-muted-foreground';

function BoardArtifactsCard({ id, summary, availableHeight }: {
  id: string;
  summary: NonNullable<AreaData['artifactSummary']>;
  availableHeight?: number;
}) {
  const actions = useContext(BoardActionsContext);
  const room = availableHeight === undefined ? Infinity : availableHeight - 38;
  const rowHeight = availableHeight === undefined ? 36 : 28;
  const hasAiFooter = summary.ai > 0;
  const reserve = hasAiFooter ? 28 : 0;
  const withAllRows = summary.total <= 3 && summary.total * rowHeight + reserve <= room;
  const rowCount = Math.max(0, Math.min(3, Math.floor((room - (withAllRows ? reserve : 28)) / rowHeight)));
  const rows = summary.rows.slice(0, rowCount);
  const more = summary.total - rows.length;
  const aiNames = (summary.aiTitles ?? []).slice(0, 3).join(', ');
  const aiLine = summary.ai > 0 ? `+ ${summary.ai} for the AI${aiNames ? ` (${aiNames})` : ''}` : '';
  const showFooter = (more > 0 || Boolean(aiLine)) && room >= 24;
  return <div data-board-artifacts=""
    className={cn('pointer-events-auto cursor-pointer nodrag flex h-full w-full flex-col overflow-hidden rounded-card border border-border bg-card px-3', availableHeight === undefined ? 'py-1.5' : 'py-1')}
    onClick={event => brickPress(event, card => card.querySelector('button.board-area'))}>
    <Anchors />
    <div className="flex items-center justify-between gap-2">
      <button type="button" className="board-area nopan flex min-h-7 min-w-0 items-center gap-1.5 rounded-sm text-left text-sm focus-visible:outline-2 focus-visible:outline-ring"
        onClick={event => actions?.openArea?.(id, event.currentTarget)}>
        <strong className="font-semibold">Artifacts</strong>{' '}
        <span className="text-muted-foreground">{summary.total}</span>
        {!showFooter && aiLine && <span className={cn('min-w-0 truncate', AREA_TEXT)}>{aiLine}</span>}
      </button>
      <button type="button" aria-label="Open Artifacts" title="Open Artifacts" onClick={actions?.openArtifacts}
        className="nopan inline-flex h-7 shrink-0 items-center gap-0.5 rounded-sm px-1.5 text-xs text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring">
        <span>All artifacts</span>
        <ChevronRight className="size-3.5" aria-hidden="true" />
      </button>
    </div>
    {rows.map(({ title, path, repo, label, age, edited, author, picture }) => {
      const Icon = picture ? FileImage : FileText;
      const authorLabel = artifactAuthorLabel(author);
      const timeText = edited || (age ? `edited ${age}` : '');
      const rowLabel = [title, label, authorLabel, timeText].filter(Boolean).join(', ');
      return <button key={JSON.stringify([repo?.name, path])} type="button"
      data-path={path} data-artifact-title={title} aria-label={rowLabel} title={[title, authorLabel, timeText].filter(Boolean).join(' · ')}
      className={cn('nopan flex w-full min-w-0 items-center gap-2 rounded-sm text-left text-sm hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring', availableHeight === undefined ? 'min-h-9' : 'min-h-7')}
      onClick={event => actions?.openInReader({ path, title, repo }, event.currentTarget)}>
      <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      <span className="min-w-24 flex-1 truncate">{title}</span>
      {label && <span className={cn('max-w-20 shrink-0 truncate rounded-sm bg-muted px-1.5', AREA_TEXT)}>{label}</span>}
      {(authorLabel || timeText) && <span className={cn('ml-auto max-w-[48%] shrink truncate whitespace-nowrap', AREA_TEXT)}>
        {authorLabel && <span className="font-medium text-foreground/85" data-artifact-author="">{authorLabel}</span>}
        {authorLabel && timeText && ' · '}
        {timeText}
      </span>}
    </button>;
    })}
    {showFooter && <div className="mt-1 flex items-center gap-2 border-t border-border/60 pt-1">
      {more > 0 && <button type="button" onClick={actions?.openArtifacts}
        className={cn('nopan min-h-6 shrink-0 rounded-sm px-1 hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring', AREA_TEXT)}>+{more} more</button>}
      {aiLine && <span className={cn('min-w-0 truncate', AREA_TEXT)} title={aiLine}>{aiLine}</span>}
    </div>}
  </div>;
}

/** An area at Level 0: an interactive overview card summarizing a checkpoint or logical area. It shows only what the Area has. */
export function BoardArea({ id, data }: NodeProps<AreaNode>) {
  const actions = useContext(BoardActionsContext);
  const [failedPics, setFailedPics] = useState<string[]>([]);
  const visiblePics = data.pictures.filter((pic) => !failedPics.includes(pic.path));
  const waiting = data.waitingCount;
  const border = data.done ? 'border-success/50' : 'border-border';
  // Workspace files shows no counts on the overview, at any size: the card itself opens the files
  const countItems = data.kind === 'files' ? [] : areaCountItems(data);
  const stepsLabel = areaSteps(data);
  const progress = data.stepsTotal ? (data.stepsDone / data.stepsTotal) * 100 : 0;
  const showFooter = data.heroShowFooter ?? true;
  const footer = showFooter && (countItems.length > 0 || Boolean(data.warning));
  const showPictures = data.heroShowPictures ?? true;
  const showPreview = data.heroShowPreview ?? true;
  const stepLimit = data.heroOpenStepLimit ?? 3;

  if (data.artifactSummary) return <BoardArtifactsCard id={id} summary={data.artifactSummary} />;

  return (
    <div className="relative h-full w-full rounded-2xl">
      <Anchors />
      {data.fresh && <span key={data.freshKey ?? data.title} aria-hidden="true" className="board-fresh" />}
      <div
        className={cn(
          'pointer-events-auto cursor-pointer nodrag relative flex h-full w-full flex-col overflow-hidden rounded-2xl border bg-card p-3 text-left text-card-foreground shadow-xs transition-colors hover:bg-accent/35',
          border,
        )}
        onClick={(event) => brickPress(event, (card) => card.querySelector('button.board-area'))}
      >
        <button
          type="button"
          onClick={(event) => { if (!hasDragSelection(event.currentTarget, event)) actions?.openArea?.(id, event.currentTarget); }}
          aria-label={areaLabel(data)}
          className="board-area nodrag nopan select-text flex w-full flex-col text-left focus-visible:outline-2 focus-visible:outline-ring rounded-lg cursor-pointer"
        >
          <span className={cn('flex h-5 w-full shrink-0 items-center gap-1.5 whitespace-nowrap', AREA_TEXT)}>
            {data.kind === 'checkpoint' && (
              data.done ? (
                <Badge variant="success" className="board-area-badge sm:h-5 sm:text-[13.5px]">Done</Badge>
              ) : data.current && areaFocusWord(data) !== 'Next up' ? (
                // "Next up" is on the Now line above the Board; the focus card is the large one, so it needs no badge to say so
                <Badge variant={data.nowSet ? 'default' : 'outline'} className="board-area-badge sm:h-5 sm:text-[13.5px]">{areaFocusWord(data)}</Badge>
              ) : null
            )}
            {/* The plan's own Area is titled Plan, so it carries no "Plan" chip as well */}
            {waiting > 0 && <Badge variant="info" className="board-area-badge sm:h-5 sm:text-[13.5px]">{waitingText(waiting)}</Badge>}
            <ChevronRight aria-hidden="true" className="ml-auto size-4 shrink-0 text-muted-foreground" />
          </span>

          <span className="nodrag select-text mt-1.5 line-clamp-2 shrink-0 text-sm font-semibold leading-5 text-foreground" title={data.title}>
            {data.fresh && !data.current && !data.done && (
              <FreshDot inline />
            )}
            {data.title}
          </span>

          {!isStepless(data.kind) && (
            <span className="mt-1 block shrink-0 w-full">
              <span className={cn('block truncate', AREA_TEXT)}>{stepsLabel}</span>
              <span aria-hidden="true" className="mt-1 block h-1.5 overflow-hidden rounded-full bg-muted">
                <span
                  className={cn('block h-full rounded-full', data.done ? 'bg-success' : 'bg-primary')}
                  style={{ width: `${progress}%` }}
                />
              </span>
            </span>
          )}
        </button>

        {/* The open steps inside the focus Area: Now/Next up step and the next two open steps, each a real button in the tab order */}
        {data.openSteps && data.openSteps.length > 0 && stepLimit > 0 && (
          <div className="mt-2 space-y-1">
            {data.openSteps.slice(0, stepLimit).map((step, idx) => {
              const isNow = idx === 0 && data.nowSet;
              const isNextUp = idx === 0 && !data.nowSet;
              const text = plainText(step.text);
              return (
                <button
                  key={step.key}
                  type="button"
                  data-step-key={step.key}
                  title={text}
                  aria-label={text}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (hasDragSelection(e.currentTarget, e)) return;
                    actions?.openStep?.(id, step.key, e.currentTarget);
                  }}
                  className={cn(
                    'nodrag nopan select-text flex w-full items-center gap-2 rounded-md px-2 py-1 text-left text-xs transition-colors hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring cursor-pointer',
                    idx === 0 ? 'bg-muted/40 font-medium text-foreground' : 'text-muted-foreground',
                  )}
                >
                  {isNow && <span aria-hidden="true" className="board-now-dot size-2 shrink-0 rounded-full bg-state-now" />}
                  {isNextUp && <span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-muted-foreground/40" />}
                  {idx > 0 && <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-muted-foreground/30" />}
                  {/* "Now" is said here as on the Now line; "Next up" only there, so it is on the Board once */}
                  {isNow && <span className="shrink-0 font-semibold text-state-now">Now</span>}
                  <span className="nodrag select-text min-w-0 flex-1 truncate">{text}</span>
                </button>
              );
            })}
          </div>
        )}

        {showPictures && visiblePics.length > 0 && actions ? (
          <div className="mt-2 flex h-16 shrink-0 items-center gap-2 overflow-hidden rounded-md">
            {visiblePics.map((pic) => (
              <button
                key={pic.card ?? pic.path}
                type="button"
                data-path={pic.path}
                {...(pic.card ? { 'data-card': pic.card } : {})}
                aria-label={pic.alt || pic.path}
                title={pic.alt || pic.path}
                onClick={(e) => {
                  e.stopPropagation();
                  actions.openInReader({
                    path: pic.path,
                    title: pic.title ?? (pic.alt || pic.path),
                    ...(pic.card ? { card: pic.card } : {}),
                    ...(pic.stepKey ? { stepKey: pic.stepKey } : {}),
                    ...(pic.text ? { text: pic.text } : {}),
                    ...(pic.byline ? { byline: pic.byline } : {}),
                  }, e.currentTarget);
                }}
                className="nodrag nopan relative h-full w-20 shrink-0 overflow-hidden rounded border border-border/50 cursor-pointer focus-visible:outline-2 focus-visible:outline-ring hover:opacity-85 transition-opacity"
              >
                <img
                  src={pictureSrc(actions, pic.path)}
                  alt=""
                  aria-hidden="true"
                  loading="lazy"
                  onError={() => {
                    setFailedPics((prev) => (prev.includes(pic.path) ? prev : [...prev, pic.path]));
                  }}
                  className="h-full w-full object-cover"
                />
              </button>
            ))}
          </div>
        ) : showPreview && data.preview ? (
          <span className={cn('pointer-events-auto nodrag nopan select-text mt-2 line-clamp-2 shrink-0', AREA_TEXT)}>{data.preview}</span>
        ) : null}

        {footer && (
          <>
            <span aria-hidden="true" className="min-h-2 flex-1" />
            <div className={cn('flex shrink-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 border-t border-border/50 pt-2', AREA_TEXT)}>
              {countItems.map((item, idx) => (
                <Fragment key={item.kind}>
                  {idx > 0 && <span aria-hidden="true" className="select-none text-muted-foreground/60">·</span>}
                  <button
                    type="button"
                    data-count-kind={item.kind}
                    aria-label={item.actionLabel}
                    title={item.actionLabel}
                    onClick={(e) => {
                      e.stopPropagation();
                      actions?.openCount?.(id, item.kind, e.currentTarget);
                    }}
                    className={cn('nodrag nopan inline-flex min-h-[24px] items-center rounded px-1 text-[12px] leading-4 text-muted-foreground transition-colors hover:bg-accent/50 hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring cursor-pointer', item.warn && 'font-medium text-warning-foreground')}
                  >
                    {item.label}
                  </button>
                </Fragment>
              ))}
              {data.warning && <span className="text-destructive-foreground">{data.warning}</span>}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

/**
 * The count line of an answer in the overview, on one line: the counts are cut at their end when the card is narrow, and
 * "N changed since" stays whole, in the warning colour, because it is the one that wants a look.
 */
function AnswerCountLine({ data }: { data: AreaData }) {
  const words = answerCountWords(data.answerCounts ?? { parts: 0, code: 0, pictures: 0, changed: 0 });
  const changed = words.find((word) => word.kind === 'changed');
  const rest = words.filter((word) => word.kind !== 'changed').map((word) => word.label).join(' · ');
  return (
    <span className="flex min-w-0 whitespace-nowrap">
      <span className="min-w-0 truncate">{rest}</span>
      {changed && <span className="shrink-0 whitespace-pre font-medium text-warning-foreground">{rest ? ' · ' : ''}{changed.label}</span>}
    </span>
  );
}

/** How wide a count button's words are at 12 px, with its padding: a guess made without the browser. */
const newsLabelWidth = (label: string) => Math.ceil(textEm(label) * 12) + 8;

/**
 * "1 question" on a row or card of an Area: the answers about it, as a button of its own that opens the newest answer.
 * On `BoardAreaRow`, this always renders as its own non-shrinking button so disposable secondary news never clips it.
 */
function QuestionCount({ id, data, className }: { id: string; data: AreaData; className?: string }) {
  const actions = useContext(BoardActionsContext);
  const item = data.questionItem;
  if (!item) return null;
  return (
    <button
      type="button"
      data-count-kind="question"
      aria-label={item.actionLabel}
      title={item.actionLabel}
      onClick={(e) => {
        e.stopPropagation();
        actions?.openCount?.(id, 'question', e.currentTarget);
      }}
      className={cn('nodrag nopan inline-flex min-h-[24px] shrink-0 items-center whitespace-nowrap rounded px-1 text-[12px] leading-4 text-muted-foreground transition-colors hover:bg-accent/50 hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring cursor-pointer', className)}
    >
      {item.label}
    </button>
  );
}

/** Whether an Area is done, under way ("Now") or neither, as a mark that stays quiet: neither is the usual and says nothing. */
function AreaMark({ data }: { data: AreaData }) {
  if (data.done) return <span className="inline-flex items-center"><CircleCheck aria-hidden="true" className="size-4 shrink-0 text-state-done" /><span className="sr-only">Done</span></span>;
  if (data.nowSet) return <span aria-hidden="true" className="flex size-4 shrink-0 items-center justify-center"><span className="board-now-dot size-2 rounded-full bg-state-now" /></span>;
  if (data.kind === 'questions') return <CircleHelp aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />;
  if (data.kind === 'files') return <FileText aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />;
  return <Circle aria-hidden="true" className="size-4 shrink-0 text-muted-foreground/50" />;
}

/** An area at Level 0 as one line, where the cards would not be readable: its state, its title, how far it is, and a thin bar. A press steps into it, as on the card. */
export function BoardAreaRow({ id, data, width }: NodeProps<AreaRowNode>) {
  const actions = useContext(BoardActionsContext);
  const progress = data.stepsTotal ? (data.stepsDone / data.stepsTotal) * 100 : 0;
  const isNotStarted = !isStepless(data.kind) && data.stepsTotal > 0 && data.stepsDone === 0;
  const listArea = data.kind === 'files' || data.kind === 'questions';
  // Workspace files shows no counts on the overview ("771 docs · 18 pages · 533 pictures" says nothing to act on)
  const fileCounts = data.kind === 'questions' ? areaCounts(data).join(' · ') : '';
  const fileFullCounts = listArea ? areaCounts(data).join(' · ') : '';
  const rowWidth = width ?? AREA_ROW.minWidth;
  const rowLayout = areaRowSecondaryRoom(data, rowWidth, { fileCounts });

  // Disposable news buttons stand in at most 45% of the row and never squeeze the title or "1 question" (rendered separately via QuestionCount)
  const rawNewsItems = data.newsItems ?? [];
  const disposableNews = rawNewsItems.filter((item) => item.kind !== 'question');
  const newsBudget = Math.max(0, Math.min(rowWidth * 0.45 * 0.92, rowLayout.room));
  let newsShown: typeof rawNewsItems = [];
  if (rowLayout.showSecondary && disposableNews.length > 0) {
    const hasQuestionNews = rawNewsItems.some((item) => item.kind === 'question');
    const questionNewsReserve = hasQuestionNews && data.questionItem ? newsLabelWidth(data.questionItem.label) + 10 : 0;
    newsShown = hasQuestionNews
      ? fitNewsItems(rawNewsItems, newsBudget + questionNewsReserve, newsLabelWidth).filter((item) => item.kind !== 'question')
      : [...disposableNews];
    while (newsShown.length > 0) {
      const used = newsShown.reduce((sum, item, idx) => sum + newsLabelWidth(item.label) + (idx > 0 ? 8 : 0), 0);
      if (used <= newsBudget) break;
      newsShown = newsShown.slice(0, -1);
    }
  }

  const waitingTextValue = data.waitingQuestion ?? (data.waitingCount > 0 ? waitingText(data.waitingCount) : undefined);
  const hiddenSubtitle =
    !rowLayout.showSecondary && data.tier === 2 ? waitingTextValue
      : !rowLayout.showSecondary && data.tier === 4 ? data.nextOpenStep
        : undefined;

  if (data.artifactSummary) return <BoardArtifactsCard id={id} summary={data.artifactSummary} availableHeight={AREA_ROW.height} />;

  return (
    <div
      className={cn(
        '@container pointer-events-auto cursor-pointer nodrag relative flex h-full w-full items-center gap-2.5 overflow-hidden rounded-lg bg-card px-3 text-left text-card-foreground transition-colors hover:bg-accent',
        isNotStarted && 'opacity-85'
      )}
      onClick={(event) => brickPress(event, (card) => card.querySelector('button.board-area'))}
    >
      <Anchors />
      {data.fresh && <span key={data.freshKey ?? data.title} aria-hidden="true" className="board-fresh rounded-lg" />}
      <button
        type="button"
        onClick={(event) => { if (!hasDragSelection(event.currentTarget, event)) actions?.openArea?.(id, event.currentTarget); }}
        aria-label={areaLabel(data, hiddenSubtitle)}
        className={cn(
          'board-area nodrag nopan select-text flex items-center gap-2.5 text-left cursor-pointer focus-visible:outline-2 focus-visible:outline-ring rounded',
          listArea
            ? (rowLayout.showSecondary ? 'shrink-0' : 'min-w-0 shrink')
            : (rowLayout.showSecondary ? 'grow shrink-0' : 'min-w-0 flex-auto'),
        )}
      >
        <AreaMark data={data} />
        <span className={cn('nodrag select-text text-sm font-medium leading-5 text-foreground', listArea ? 'min-w-0 truncate whitespace-nowrap' : 'min-w-0 flex-auto truncate')} title={data.title}>
          {data.fresh && !data.current && !data.done && (
            <FreshDot inline />
          )}
          {data.title}
        </span>
      </button>
      {/* Tier 2: Waits for you, with the question's first words */}
      {data.tier === 2 && waitingTextValue && (
        rowLayout.showSecondary ? (
          <span className="min-w-0 max-w-[24ch] shrink-[100] truncate text-xs font-medium text-info-foreground" title={waitingTextValue}>
            <span aria-hidden="true" className="mr-1 inline-block size-1.5 rounded-full bg-info-foreground" />
            {waitingTextValue}
          </span>
        ) : (
          <span className="sr-only">{waitingTextValue}</span>
        )
      )}
      {/* Tier 3: Moved since you looked, saying what ("2 commits, 1 picture") */}
      {data.tier === 3 && newsShown.length > 0 ? (
        <span className="flex min-w-0 max-w-[45%] shrink-[100] items-center gap-1 overflow-hidden text-xs" title={data.newsSummary}>
          {newsShown.map((item, idx) => (
            <Fragment key={item.kind}>
              {idx > 0 && <span aria-hidden="true" className="-ml-1 shrink-0 select-none text-muted-foreground/60">,</span>}
              <button
                type="button"
                aria-label={item.actionLabel}
                title={item.actionLabel}
                onClick={(e) => {
                  e.stopPropagation();
                  actions?.openCount?.(id, item.kind, e.currentTarget);
                }}
                data-count-kind={item.kind}
                className={cn('nodrag nopan inline-flex min-h-[24px] items-center rounded px-1 text-xs text-muted-foreground transition-colors hover:bg-accent/80 hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring cursor-pointer', newsButtonFit(data, item.kind))}
              >
                <span className="truncate">{item.label}</span>
              </button>
            </Fragment>
          ))}
        </span>
      ) : data.tier === 3 && rawNewsItems.length === 0 && data.newsSummary && rowLayout.showSecondary ? (
        <span className="min-w-0 max-w-[45%] shrink-[100] truncate text-xs text-muted-foreground" title={data.newsSummary}>
          {data.newsSummary}
        </span>
      ) : null}
      {/* Tier 4: its next open step in place of a bare count, and 0 of 4 quietly at the end */}
      {data.tier === 4 && data.nextOpenStep && rowLayout.showSecondary && (
        <span className="min-w-0 max-w-[28ch] shrink-[100] truncate text-xs text-muted-foreground" title={data.nextOpenStep}>
          {data.nextOpenStep}
        </span>
      )}
      {/* "Next up" is said on the Now line only; a row says Now or Last worked on */}
      {!data.done && data.current && !isStepless(data.kind) && areaFocusWord(data) !== 'Next up' && <span className={cn('shrink-0 whitespace-nowrap text-xs font-medium', data.nowSet ? 'text-state-now' : 'text-muted-foreground')}>{areaFocusWord(data)}</span>}
      {data.waitingCount > 0 && (data.tier !== 2 || !rowLayout.showSecondary) && (
        <span aria-hidden="true" title={waitingText(data.waitingCount)} className="flex shrink-0 items-center gap-1 whitespace-nowrap text-xs font-medium text-info-foreground">
          <span className="size-1.5 shrink-0 rounded-full bg-info-foreground" />Waiting
        </span>
      )}
      <QuestionCount id={id} data={data} />
      {fileCounts && data.tier !== 2 && data.tier !== 3 && rowLayout.showSecondary && (
        <span className="min-w-0 flex-1 shrink-[100] truncate text-right text-xs leading-4 text-muted-foreground" title={fileFullCounts || fileCounts}>
          {data.kind === 'questions' ? <AnswerCountLine data={data} /> : fileCounts}
        </span>
      )}
      {!isStepless(data.kind) && data.stepsTotal > 0 && (
        <>
          <span className={cn('shrink-0 whitespace-nowrap text-[length:var(--type-board-meta-size)] leading-4 tabular-nums', isNotStarted ? 'text-muted-foreground/70' : 'text-muted-foreground')}>
            {stepsText(data)}
          </span>
          <span
            aria-hidden="true"
            className={cn(
              'h-1 w-12 shrink-0 overflow-hidden rounded-full bg-muted-foreground/20',
              (data.waitingCount > 0 || Boolean(data.nextOpenStep) || (data.tier === 3 && Boolean(data.newsSummary)) || (data.tier === 2 && Boolean(data.waitingQuestion)) || (!data.done && data.current)) && 'hidden @[28rem]:block'
            )}
          >
            <span className={cn('block h-full rounded-full', data.done ? 'bg-success' : 'bg-primary')} style={{ width: `${progress}%` }} />
          </span>
        </>
      )}
    </div>
  );
}

/**
 * An area at Level 0 as a small card, where the full cards would not be readable but a grid of them fits: its state, its title,
 * how far it is, and a picture when there is room. The whole card is the button, and a press steps into it, as on the card.
 */
export function BoardAreaMini({ id, data, width, height }: NodeProps<AreaMiniNode>) {
  const actions = useContext(BoardActionsContext);
  const cardRef = useRef<HTMLDivElement>(null);
  const placeholderRef = useRef<HTMLSpanElement>(null);
  const [failedPics, setFailedPics] = useState<string[]>([]);
  const picture = data.pictures.find((pic) => !failedPics.includes(pic.path));
  const hasStatus = (data.current && !isStepless(data.kind)) ||
    data.waitingCount > 0 ||
    Boolean(data.tier === 2 && (data.waitingQuestion || data.waitingCount > 0)) ||
    Boolean(data.tier === 3 && (data.newsItems?.length || data.newsSummary));
  const showPicture = Boolean(picture && actions && miniShowsPicture(width ?? 0, height ?? 0, hasStatus));
  const pictureRoom = showPicture ? 88 : 0; // 80 px preview plus 8 px gap
  const statusLine = (height ?? 0) >= MINI_STATUS_LINE;
  const hasSteps = !isStepless(data.kind) && data.stepsTotal > 0;
  const progress = data.stepsTotal ? (data.stepsDone / data.stepsTotal) * 100 : 0;
  const isNotStarted = !isStepless(data.kind) && data.stepsTotal > 0 && data.stepsDone === 0;

  const hasCountButtons = Boolean(data.tier === 3 && data.newsItems && data.newsItems.length > 0 && actions);
  const newsRoom = Math.max(0, ((width ?? 240) - 26 - pictureRoom - (statusLine ? 24 : hasSteps ? stepCountWidth(stepsText(data)) + 10 : 0)) * 0.97);
  const newsShown = fitNewsItems(data.newsItems ?? [], newsRoom, newsLabelWidth);
  // "1 question" stands at the end of the card's last line, as a button of its own over room the line keeps free for it; where the card
  // has its buttons for what is new it stands among them
  const showQuestion = Boolean(data.questionItem && actions && !hasCountButtons);
  const questionRoom = data.questionItem ? Math.ceil(textEm(data.questionItem.label) * 12) + 16 : 0;

  // The second line draws its subtitle with room for about 12 characters or not at all, and its bar only where it is 32 px or more
  const subtitleText = !statusLine && data.tier === 2 ? data.waitingQuestion : data.tier === 4 ? data.nextOpenStep : undefined;
  const otherPx = statusLine ? 0
    : (data.tier === 3 ? Math.min(120, newsShown.length > 0 ? newsShown.reduce((sum, item) => sum + newsLabelWidth(item.label) + 4, 0) : Math.ceil(textEm(data.newsSummary ?? '') * 12)) : 0)
      + (!data.done && data.tier !== 2 && data.tier !== 3 && data.current && data.kind !== 'work' ? Math.ceil(textEm(areaFocusWord(data)) * 12) + 8 : 0)
      + (data.tier !== 2 && data.waitingCount > 0 ? 72 : 0);
  const secondLine = miniCountLine({
    room: (width ?? 240) - 24 - pictureRoom - (showQuestion ? questionRoom : 0) - (data.tier === 2 && subtitleText ? 10 : 0),
    data,
    subtitle: subtitleText,
    hasSteps,
    other: otherPx,
  });
  const isTwoLineTitle = (data.title?.length ?? 0) > 25;
  const [overlayPos, setOverlayPos] = useState<{ top: number; left: number; maxWidth?: number }>({
    top: statusLine ? (isTwoLineTitle ? 52 : 34) : 48,
    left: statusLine ? 36 : 12,
  });

  useLayoutEffect(() => {
    if (placeholderRef.current && cardRef.current) {
      const pRect = placeholderRef.current.getBoundingClientRect();
      const cardRect = cardRef.current.getBoundingClientRect();
      if (cardRect.width > 0 && pRect.width > 0) {
        const scale = cardRef.current.offsetWidth > 0 ? cardRect.width / cardRef.current.offsetWidth : 1;
        const next = {
          top: Math.round((pRect.top - cardRect.top) / scale),
          left: Math.round((pRect.left - cardRect.left) / scale),
          maxWidth: Number((pRect.width / scale).toFixed(2)),
        };
        setOverlayPos((prev) =>
          prev.top === next.top && prev.left === next.left && prev.maxWidth === next.maxWidth ? prev : next,
        );
      }
    }
  }, [
    data.title,
    data.newsSummary,
    data.newsItems,
    data.stepsDone,
    data.stepsTotal,
    data.waitingCount,
    data.nowSet,
    data.focusSource,
    data.done,
    hasStatus,
    showPicture,
    hasCountButtons,
    width,
    height,
    statusLine,
  ]);

  if (data.artifactSummary) return <BoardArtifactsCard id={id} summary={data.artifactSummary} availableHeight={height} />;

  if (data.kind === 'files' || data.kind === 'questions') {
    const pics = data.pictures.filter((pic) => !failedPics.includes(pic.path)).slice(0, 3);
    const fullCounts = areaCounts(data).join(' · ');
    const fileCounts = data.kind === 'questions' ? areaCounts(data).join(' · ') : '';
    const thumbSize = (height ?? 0) >= 108 ? 'h-9 w-14' : (height ?? 0) >= 90 ? 'h-7 w-12' : 'h-6 w-10';
    // A question may run to two lines; the first line of its answer is then shown only where there is room for both
    const isQuestion = data.kind === 'questions';
    const twoLineTitle = isQuestion && textEm(data.title) * 14 * 1.08 > Math.max(60, (width ?? 240) - 24 - 24 - 12);
    // What moved ("Answer updated") takes the place of the first line of the answer
    const showNews = isQuestion && Boolean(data.newsSummary);
    const showPreview = !showNews && pics.length === 0 && Boolean(data.preview) && (!twoLineTitle || (height ?? 0) >= 100);
    return (
      <div
        ref={cardRef}
        onClick={(event) => brickPress(event, (card) => card.querySelector('button.board-area'))}
        className={cn(
          'pointer-events-auto nodrag relative flex h-full w-full flex-col justify-between overflow-hidden rounded-xl border border-border/60 bg-card px-3 text-left text-card-foreground shadow-xs cursor-pointer',
          (height ?? 0) < 96 ? 'gap-0.5 py-1.5' : 'gap-1 py-2',
          'transition-[transform,box-shadow,border-color] duration-150 ease-out hover:-translate-y-0.5 hover:border-foreground/20 hover:shadow-md',
          'motion-reduce:transition-none motion-reduce:hover:translate-y-0',
        )}
      >
        <Anchors />
        {data.fresh && <span key={data.freshKey ?? data.title} aria-hidden="true" className="board-fresh rounded-xl" />}
        <button
          type="button"
          onClick={(event) => { if (!hasDragSelection(event.currentTarget, event)) actions?.openArea?.(id, event.currentTarget); }}
          aria-label={areaLabel(data)}
          className={cn('board-area nodrag nopan select-text flex w-full min-w-0 gap-2 rounded text-left focus-visible:outline-2 focus-visible:outline-ring cursor-pointer', isQuestion ? 'items-start' : 'items-center')}
        >
          <span className={cn(isQuestion && 'mt-0.5')}><AreaMark data={data} /></span>
          <span className={cn('nodrag select-text min-w-0 flex-1 text-sm font-medium leading-5 text-foreground', isQuestion ? 'line-clamp-2' : 'truncate')} title={data.title}>
            {data.title}
          </span>
        </button>
        {pics.length > 0 && actions && (
          <div className="flex shrink-0 items-center gap-1.5 overflow-hidden">
            {pics.map((pic) => (
              <button
                key={pic.card ?? pic.path}
                type="button"
                data-path={pic.path}
                {...(pic.card ? { 'data-card': pic.card } : {})}
                aria-label={pic.alt || pic.path}
                title={pic.alt || pic.path}
                onClick={(e) => {
                  e.stopPropagation();
                  actions.openInReader({
                    path: pic.path,
                    title: pic.title ?? (pic.alt || pic.path),
                    ...(pic.card ? { card: pic.card } : {}),
                    ...(pic.stepKey ? { stepKey: pic.stepKey } : {}),
                    ...(pic.text ? { text: pic.text } : {}),
                    ...(pic.byline ? { byline: pic.byline } : {}),
                  }, e.currentTarget);
                }}
                className={cn(
                  'nodrag nopan relative shrink-0 overflow-hidden rounded border border-border/50 cursor-pointer focus-visible:outline-2 focus-visible:outline-ring hover:opacity-85 transition-opacity',
                  thumbSize,
                )}
              >
                <img
                  src={pictureSrc(actions, pic.path)}
                  alt=""
                  aria-hidden="true"
                  loading="lazy"
                  onError={() => setFailedPics((prev) => (prev.includes(pic.path) ? prev : [...prev, pic.path]))}
                  className="h-full w-full object-cover"
                />
              </button>
            ))}
          </div>
        )}
        {showNews && <span className="pointer-events-auto nodrag nopan select-text line-clamp-1 text-xs font-medium leading-4 text-foreground" title={data.newsSummary}>{data.newsSummary}</span>}
        {showPreview && (
          <span className="pointer-events-auto nodrag nopan select-text line-clamp-1 text-xs leading-4 text-muted-foreground">{data.preview}</span>
        )}
        {fileCounts && (
          <span className={cn('min-w-0 text-xs leading-4 text-muted-foreground', data.kind !== 'questions' && 'break-words')} title={fullCounts}>
            {data.kind === 'questions' ? <AnswerCountLine data={data} /> : fileCounts}
          </span>
        )}
      </div>
    );
  }

  const status = (
    <>
      {data.tier === 2 && (data.waitingQuestion || data.waitingCount > 0) && (statusLine || !data.waitingQuestion || secondLine.subtitle) && (
        <span aria-hidden="true" data-area-subtitle={statusLine ? undefined : ''} title={data.waitingQuestion ?? waitingText(data.waitingCount)} style={!statusLine && data.waitingQuestion ? { maxWidth: secondLine.subtitleMax + 10 } : undefined} className="flex min-w-0 max-w-[22ch] items-center gap-1 text-xs font-medium leading-4 text-info-foreground">
          <span className="size-1.5 shrink-0 rounded-full bg-info-foreground" />
          <span className="min-w-0 truncate">{data.waitingQuestion ?? 'Waiting'}</span>
        </span>
      )}
      {data.tier === 3 && hasCountButtons && newsShown.length > 0 ? (
        <span
          ref={placeholderRef}
          aria-hidden="true"
          title={data.newsSummary}
          className="invisible flex h-6 min-w-0 items-center gap-1 overflow-hidden text-xs leading-4"
        >
          {newsShown.map((item, idx) => (
            <Fragment key={item.kind}>
              {idx > 0 && <span className="-ml-1 shrink-0 select-none">,</span>}
              <span className={cn('inline-flex min-h-[24px] items-center px-1 text-xs', newsButtonFit(data, item.kind))}>
                <span className="truncate">{item.label}</span>
              </span>
            </Fragment>
          ))}
        </span>
      ) : data.tier === 3 && data.newsSummary ? (
        <span
          ref={placeholderRef}
          className="min-w-0 truncate text-xs leading-4 text-muted-foreground"
          title={data.newsSummary}
        >
          {data.newsSummary}
        </span>
      ) : null}
      {!data.done && data.tier !== 2 && data.tier !== 3 && data.current && data.kind !== 'work' && (
        <span className={cn('shrink-0 whitespace-nowrap text-xs font-medium leading-4', data.nowSet ? 'text-state-now' : 'text-muted-foreground')}>
          {areaFocusWord(data)}
        </span>
      )}
      {data.tier !== 2 && data.waitingCount > 0 && (
        <span aria-hidden="true" title={waitingText(data.waitingCount)} className="flex shrink-0 items-center gap-1 whitespace-nowrap text-xs font-medium leading-4 text-info-foreground">
          <span className="size-1.5 shrink-0 rounded-full bg-info-foreground" />Waiting
        </span>
      )}
    </>
  );

  return (
    <div ref={cardRef} className={cn('relative h-full w-full rounded-xl', isNotStarted && 'opacity-85')}>
      <Anchors />
      {data.fresh && <span key={data.freshKey ?? data.title} aria-hidden="true" className="board-fresh rounded-xl" />}
      <button
        type="button"
        onClick={(event) => { if (!hasDragSelection(event.currentTarget, event)) actions?.openArea?.(id, event.currentTarget); }}
        aria-label={areaLabel(data, !secondLine.subtitle ? subtitleText : undefined)}
        title={!secondLine.subtitle && subtitleText ? `${data.title}: ${subtitleText}` : undefined}
        className={cn(
          'board-area nodrag nopan select-text relative flex h-full w-full items-stretch gap-2 overflow-hidden rounded-xl border bg-card px-3 py-2.5 text-left text-card-foreground shadow-xs',
          'transition-[transform,box-shadow,border-color] duration-150 ease-out hover:-translate-y-0.5 hover:border-foreground/20 hover:shadow-md',
          'motion-reduce:transition-none motion-reduce:hover:translate-y-0',
          data.current ? 'border-primary/40' : 'border-border/60',
        )}
      >
        <span className="flex min-w-0 flex-1 flex-col justify-between gap-1">
          <span className="flex min-w-0 flex-col gap-0.5">
            <span className="flex min-w-0 items-start gap-2">
              <span className="mt-0.5"><AreaMark data={data} /></span>
              <span className="nodrag select-text line-clamp-2 min-w-0 text-sm font-medium leading-5 text-foreground" title={data.title}>
                {data.fresh && !data.current && !data.done && (
                  <FreshDot inline />
                )}
                {data.title}
              </span>
            </span>
            {statusLine && hasStatus && <span className="flex min-w-0 items-center gap-2 pl-6">{status}</span>}
          </span>
          {(hasSteps || (!statusLine && hasStatus) || showQuestion) && (
            <span className="flex min-w-0 items-center gap-2" style={showQuestion ? { paddingRight: questionRoom } : undefined}>
              {!statusLine && status}
              {data.tier === 4 && data.nextOpenStep && secondLine.subtitle && (
                <span data-area-subtitle="" style={{ maxWidth: secondLine.subtitleMax }} className="nodrag select-text min-w-0 max-w-[22ch] truncate text-xs leading-4 text-muted-foreground" title={data.nextOpenStep}>
                  {data.nextOpenStep}
                </span>
              )}
              {hasSteps && (
                <>
                  <span className={cn('shrink-0 whitespace-nowrap text-[length:var(--type-board-meta-size)] leading-4 tabular-nums', isNotStarted ? 'text-muted-foreground/70' : 'text-muted-foreground')}>{secondLine.steps}</span>
                  {secondLine.bar && (
                    <span aria-hidden="true" data-area-progress="" className="h-1 min-w-8 flex-1 overflow-hidden rounded-full bg-muted-foreground/20">
                      <span className={cn('block h-full rounded-full', data.done ? 'bg-success' : 'bg-primary')} style={{ width: `${progress}%` }} />
                    </span>
                  )}
                </>
              )}
            </span>
          )}
        </span>
        {showPicture && picture && actions && (
          <img
            src={pictureSrc(actions, picture.path)}
            alt=""
            aria-hidden="true"
            loading="lazy"
            onError={() => setFailedPics((prev) => (prev.includes(picture.path) ? prev : [...prev, picture.path]))}
            className="w-20 shrink-0 self-stretch rounded-lg border border-border/50 object-cover dark:brightness-90"
          />
        )}
      </button>

      {/* Sibling count buttons for Tier 3, positioned over the status line */}
      {hasCountButtons && newsShown.length > 0 && (
        <span
          className="nodrag nopan absolute z-10 flex items-center gap-1 overflow-hidden text-xs leading-4"
          style={{
            top: `${overlayPos.top}px`,
            left: `${overlayPos.left}px`,
            ...(overlayPos.maxWidth !== undefined ? { maxWidth: `${overlayPos.maxWidth}px` } : {}),
          }}
        >
          {newsShown.map((item, idx) => (
            <Fragment key={item.kind}>
              {idx > 0 && <span aria-hidden="true" className="-ml-1 shrink-0 select-none text-muted-foreground/60">,</span>}
              <button
                type="button"
                aria-label={item.actionLabel}
                title={item.actionLabel}
                onClick={(e) => {
                  e.stopPropagation();
                  actions?.openCount?.(id, item.kind, e.currentTarget);
                }}
                data-count-kind={item.kind}
                className={cn('nodrag nopan inline-flex min-h-[24px] items-center rounded px-1 text-xs text-muted-foreground transition-colors hover:bg-accent/80 hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring cursor-pointer', newsButtonFit(data, item.kind))}
              >
                <span className="truncate">{item.label}</span>
              </button>
            </Fragment>
          ))}
        </span>
      )}

      {showQuestion && data.questionItem && (
        <button
          type="button"
          data-count-kind="question"
          aria-label={data.questionItem.actionLabel}
          title={data.questionItem.actionLabel}
          onClick={(e) => {
            e.stopPropagation();
            actions?.openCount?.(id, 'question', e.currentTarget);
          }}
          style={{ right: showPicture ? 105 : 13 }}
          className="nodrag nopan absolute bottom-[7px] z-10 inline-flex min-h-[24px] items-center whitespace-nowrap rounded px-1 text-[12px] leading-4 text-muted-foreground transition-colors hover:bg-accent/80 hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring cursor-pointer"
        >
          {data.questionItem.label}
        </button>
      )}

      {/* Sibling thumbnail button over picture */}
      {showPicture && picture && actions && (
        <button
          type="button"
          data-path={picture.path}
          {...(picture.card ? { 'data-card': picture.card } : {})}
          aria-label={picture.alt || picture.path}
          title={picture.alt || picture.path}
          onClick={(e) => {
            e.stopPropagation();
            actions.openInReader({
              path: picture.path,
              title: picture.title ?? (picture.alt || picture.path),
              ...(picture.card ? { card: picture.card } : {}),
              ...(picture.stepKey ? { stepKey: picture.stepKey } : {}),
              ...(picture.text ? { text: picture.text } : {}),
              ...(picture.byline ? { byline: picture.byline } : {}),
            }, e.currentTarget);
          }}
          className="nodrag nopan absolute right-3 top-2.5 bottom-2.5 w-20 rounded-lg cursor-pointer focus-visible:outline-2 focus-visible:outline-ring hover:bg-black/10 dark:hover:bg-white/10 transition-colors z-10"
        />
      )}
    </div>
  );
}

/** The last row of the overview: "N done" (or "N more") holds the Areas that did not fit, and opens them on a press. */
export function BoardAreaFold({ data }: NodeProps<AreaFoldNode>) {
  const label = foldLabel(data);
  return (
    <button
      type="button"
      aria-expanded={data.expanded}
      title={label}
      onClick={data.onToggle}
      className="board-area-fold nodrag nopan relative flex h-full w-full items-center gap-2.5 rounded-lg px-3 text-left text-[length:var(--type-board-label-size)] leading-4 text-muted-foreground transition-colors hover:bg-accent/45 hover:text-foreground"
    >
      {data.expanded ? <ChevronUp aria-hidden="true" className="size-4 shrink-0" /> : <ChevronDown aria-hidden="true" className="size-4 shrink-0" />}
      <span className="min-w-0 line-clamp-2">{label}</span>
    </button>
  );
}
