/**
 * One piece of the answer to "how does this work?": its text, its code and whether that code changed since.
 */

import { Diagram } from '../../../components/Diagram.js';
import { useContext, useEffect, useId, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import type { NodeProps } from '@xyflow/react';
import { Check, CircleHelp, TriangleAlert } from 'lucide-react';
import { cn } from '../../../lib/utils.js';
import { BoardActionsContext, BoardReadingContext, firstControl, pictureSrc } from '../boardActions.js';
import { codeHeadParts, codeStatus, codeOpenLine, differingLines, readableText, type AnswerCardData } from '../questionsArea.js';
import { READABLE_ZOOM } from '../boardRows.js';
import type { AnswerNode } from '../boardLayout.js';
import { Button, CARD_BRICK as BRICK, CARD_FOCUS, Dialog, DialogClose, DialogDescription, DialogFooter, DialogHeader, DialogPanel, DialogPopup, DialogTitle, DialogTrigger } from '../../../design/index.js';
import { Anchors, brickPress, hasDragSelection } from './cardParts.js';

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
