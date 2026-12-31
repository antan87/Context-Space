/**
 * The questions of the plan that wait for an answer: small on the overview, whole inside an Area, and the frame that pages through them.
 */

import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type MutableRefObject, type ReactNode } from 'react';
import { CircleHelp, ShieldCheck } from 'lucide-react';
import { ChatMarkdown } from '../../../components/ChatMarkdown.js';
import { InlinePlanMarkdown } from '../../../components/InlinePlanMarkdown.js';
import { cn } from '../../../lib/utils.js';
import { useAnswerDecision, type AnswerOptions } from '../../plan/planFile.js';
import { suggestedAnswers } from '../../plan/planView.js';
import { plainText } from '../../../lib/plainText.js';
import { BoardActionsContext } from '../boardActions.js';
import { ANSWER_HOLD_OFF_MS } from '../answerHoldOff.js';
import { answersThatFit, ROW_SIZE, type AnswersFit } from '../boardRows.js';
import { BOARD_SIZE, type BoardDecision, type CheckpointData } from '../boardLayout.js';
import { Button, chipClass, Dialog, DialogClose, DialogDescription, DialogFooter, DialogHeader, DialogPopup, DialogTitle, DialogTrigger, questionSurface } from '../../../design/index.js';
import { askCard } from '../../../lib/content/askText.js';
import { Anchors } from './cardParts.js';
import { CheckpointCheckFooter } from './CheckpointCheckFooter.js';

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

export function WaitingDecisionCard(props: WaitingDecisionCardProps) {
  return props.width !== undefined ? <CompactDecisionCard {...props} /> : <FullDecisionCard {...props} />;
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
export function WaitingFrame({ id, data, border, titleId, width }: { id?: string; data: CheckpointData; border: string; titleId: string; width?: number }) {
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
