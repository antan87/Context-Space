import { useLayoutEffect, useRef, useState } from 'react';
import { CircleSlash, MessageSquareText } from 'lucide-react';
import { chipClass, IconButton } from '../../design/index.js';
import { cn } from '../../lib/utils.js';
import { Button } from '../../components/ui/button.js';
import { Textarea } from '../../components/ui/textarea.js';
import { suggestedAnswers } from './planView.js';

/** What the plan records when a question was answered in a conversation, so it stops waiting here. */
export const ANSWERED_IN_CHAT = 'Answered in the chat.';
/** What the plan records when a question no longer matters. */
export const NOT_NEEDED = 'Not needed any more.';

export interface AnswerDraftFocus {
  key: string;
  start: number | null;
  end: number | null;
}

export interface AnswerBoxProps {
  question: string;
  /** The question's detail, where the AI keeps the answers it suggests. */
  detail?: string;
  /** Another change to the plan is on its way. */
  busy?: boolean;
  error?: string;
  /** Resolves true once the answer is in the plan. */
  onAnswer: (answer: string) => Promise<boolean>;
  /** Draw the suggested answers as Hairline chips (the chat pane's question bar) instead of outline buttons. */
  chips?: boolean;
  /** Optional controlled draft value so a parent can keep half-typed answers across layout or list moves. */
  value?: string;
  onValueChange?: (value: string) => void;
  /** Optional focus-restore key paired with `focusedDraftRef` when a poll moves this box in the DOM. */
  draftKey?: string;
  focusedDraftRef?: { current: AnswerDraftFocus | null };
  /** Called if restoring focus had to reveal a closed ancestor disclosure so parent state stays in sync. */
  onReveal?: () => void;
}

/**
 * How the developer answers a plan question, wherever it is shown. A suggested answer goes into the box, to send
 * as it is or to change; the box takes several lines, and Ctrl+Enter or the button sends it. The answer goes into
 * the plan, where every AI reads it.
 */
export function AnswerBox({
  question,
  detail,
  busy = false,
  error,
  onAnswer,
  chips = false,
  value,
  onValueChange,
  draftKey,
  focusedDraftRef,
  onReveal,
}: AnswerBoxProps) {
  const [localAnswer, setLocalAnswer] = useState('');
  const [sending, setSending] = useState(false);
  // A save that came back refused, shown here when the caller shows no error of its own (the progress panel).
  const [failed, setFailed] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const controlled = value !== undefined && onValueChange !== undefined;
  const answer = controlled ? value : localAnswer;
  const setAnswer = (next: string) => {
    if (controlled) onValueChange(next);
    else setLocalAnswer(next);
  };
  const recordFocus = (el: HTMLTextAreaElement) => {
    if (!draftKey || !focusedDraftRef) return;
    focusedDraftRef.current = { key: draftKey, start: el.selectionStart, end: el.selectionEnd };
  };

  useLayoutEffect(() => {
    if (!draftKey || !focusedDraftRef) return;
    const el = form.current?.querySelector<HTMLTextAreaElement>('textarea');
    const saved = focusedDraftRef.current;
    if (saved && saved.key === draftKey && el && document.activeElement !== el) {
      const { start, end } = saved;
      const details = el.closest('details');
      if (details && !details.open) {
        details.open = true;
        onReveal?.();
      }
      el.focus();
      if (start !== null && end !== null) {
        const length = el.value.length;
        el.setSelectionRange(Math.min(start, length), Math.min(end, length));
      }
      focusedDraftRef.current = { key: draftKey, start: el.selectionStart, end: el.selectionEnd };
    }
    return () => {
      if (el && focusedDraftRef.current?.key === draftKey) {
        focusedDraftRef.current = { key: draftKey, start: el.selectionStart, end: el.selectionEnd };
      }
    };
  }, [draftKey, focusedDraftRef, onReveal]);

  const options = suggestedAnswers(detail);
  const close = (text: string) => {
    if (busy || sending) return;
    setSending(true);
    setFailed(false);
    void onAnswer(text).then((ok) => {
      setSending(false);
      setFailed(!ok);
    });
  };
  const submit = () => {
    const text = answer.trim();
    if (!text || busy || sending) return;
    setSending(true);
    setFailed(false);
    void onAnswer(text).then((ok) => {
      setSending(false);
      setFailed(!ok);
      if (ok) {
        setAnswer('');
        if (draftKey && focusedDraftRef?.current?.key === draftKey) focusedDraftRef.current = null;
      }
    });
  };
  return <>
    {options.length > 0 && <div role="group" aria-label="Suggested answers" className="flex flex-wrap gap-1.5">
      {options.map((option) => {
        const pick = () => {
          setAnswer(option);
          if (draftKey && focusedDraftRef) focusedDraftRef.current = { key: draftKey, start: option.length, end: option.length };
          form.current?.querySelector('textarea')?.focus();
        };
        return chips
          ? <button key={option} type="button" className={cn(chipClass(), 'text-[12px]')} title="Puts this answer in the box" onClick={pick}>{option}</button>
          // A sentence-long suggestion wraps inside its panel instead of running out of it.
          : <Button key={option} size="xs" variant="outline" className="h-auto min-h-6 max-w-full shrink py-1 text-left text-xs whitespace-normal [overflow-wrap:anywhere]" title="Puts this answer in the box" onClick={pick}>{option}</Button>;
      })}
    </div>}
    <form ref={form} className="flex items-end gap-1.5" onSubmit={(event) => { event.preventDefault(); submit(); }}>
      <Textarea
        aria-label={`Your answer to ${question.replace(/\*\*|`/g, '')}`} rows={1} value={answer} placeholder="Your answer"
        className="max-h-32 flex-1 text-xs" style={{ minHeight: '2rem' }}
        onFocus={(event) => recordFocus(event.currentTarget)}
        onSelect={(event) => { if (document.activeElement === event.currentTarget) recordFocus(event.currentTarget); }}
        onKeyUp={(event) => { if (document.activeElement === event.currentTarget) recordFocus(event.currentTarget); }}
        onMouseUp={(event) => { if (document.activeElement === event.currentTarget) recordFocus(event.currentTarget); }}
        onChange={(event) => { setAnswer(event.target.value); recordFocus(event.currentTarget); }}
        onBlur={(event) => {
          if (draftKey && focusedDraftRef?.current?.key === draftKey && event.currentTarget.isConnected) {
            focusedDraftRef.current = null;
          }
        }}
        onKeyDown={(event) => { if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); submit(); } }}
      />
      <Button type="submit" size="xs" className="text-xs" disabled={busy || sending || !answer.trim()}>{sending ? 'Saving…' : 'Answer'}</Button>
      {/* Answered elsewhere, or moot: closed in one click instead of waiting here for ever. */}
      <IconButton type="button" label="Answered in the chat: close it" icon={<MessageSquareText aria-hidden />}
        disabled={busy || sending} onClick={() => close(ANSWERED_IN_CHAT)} />
      <IconButton type="button" label="Not needed any more: close it" icon={<CircleSlash aria-hidden />}
        disabled={busy || sending} onClick={() => close(NOT_NEEDED)} />
    </form>
    {(error || failed) && <p role="alert" className="text-xs text-destructive">{error || 'Not saved in the plan. Try again.'}</p>}
  </>;
}
