/**
 * An answer from `explain/` read as a page (owner, 18 Dec, of the folded bars on the canvas: "Wtf this is so bad"): the short answer in
 * a quiet box, then each part as a heading with its text, pictures and diagrams in order. Copied code is folded inside its part, one
 * line each, and opens in place. What the checks found is one quiet line at the top and a small mark beside a part whose copy
 * changed; nothing counts parts, copies or code blocks.
 *
 * Every card sits in `[data-board-node][data-id]` with the id the Board uses for it, so a jump, the reader and the keyboard find it
 * as they find a card on the canvas. Nothing here can be dragged, added or saved.
 */
import { createContext, useContext, useId, useLayoutEffect, useMemo, useRef, useState, type Ref } from 'react';
import { BookOpen, ChevronRight, FileCode, GitCompare, TriangleAlert } from 'lucide-react';
import { ChatMarkdown, type MarkdownDocumentLinks } from '../../components/ChatMarkdown.js';
import { Button, Dialog, DialogClose, DialogDescription, DialogFooter, DialogHeader, DialogPanel, DialogPopup, DialogTitle, IconButton } from '../../design/index.js';
import { cn } from '../../lib/utils.js';
import { BoardActionsContext, cardLinks, pictureSrc } from './boardActions.js';
import { CompareCode, codeTarget } from './cards/AnswerCard.js';
import { DiagramFixContext } from '../../components/diagramFixContext.js';
import { AnchorsContext } from './cards/cardParts.js';
import { codeHeadParts, codeStatus, freshnessLine, partFreshness, type AnswerCardDef, type AnswerCardData, type AnswerPartView, type AnswerView } from './questionsArea.js';

type CodeData = Extract<AnswerCardData, { variant: 'code' }>;

/** A copied block of code, folded to one line; opened in place, with the file (or, when it changed, both versions) a press away. */
function CodeBlock({ id, data }: { id: string; data: CodeData }) {
  const actions = useContext(BoardActionsContext);
  const [open, setOpen] = useState(false);
  const [compare, setCompare] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  const bodyId = useId();
  const head = codeHeadParts(data, data.check);
  const status = codeStatus(data.check, data.where);
  const warn = status?.tone === 'warn';
  const target = codeTarget(data);
  const opens = (data.check.status === 'matches' || data.check.status === 'moved') && target && actions?.openCode;
  // Drawn while the compare view is open, whatever the check now says: a refresh must not close it or drop the keyboard
  const compares = (data.check.status === 'changed' || compare) && target;
  const closeCompare = (next: boolean) => {
    setCompare(next);
    // The Compare button is gone when the copy matches again: the keyboard goes to the block's own line
    if (!next && data.check.status !== 'changed') requestAnimationFrame(() => { if (!document.activeElement || document.activeElement === document.body) toggle.current?.focus(); });
  };
  return <div data-board-node data-id={id} data-answer-card="code" data-answer-code={data.check.status} className="scroll-my-3 rounded-md border border-border">
    <button
      ref={toggle}
      type="button"
      aria-expanded={open}
      aria-controls={bodyId}
      aria-label={`${data.title}${warn && status ? `, ${status.label}` : ''}`}
      onClick={() => setOpen((was) => !was)}
      className="flex min-h-8 w-full min-w-0 items-center gap-1.5 rounded-md px-2 py-1 text-left font-mono text-xs text-muted-foreground outline-hidden hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring"
    >
      <ChevronRight aria-hidden="true" className={cn('size-3.5 shrink-0 transition-transform', open && 'rotate-90')} />
      {/* A long place is cut at its start, so the file's name and the lines always show */}
      <span className="min-w-0 truncate" style={{ direction: 'rtl', textAlign: 'left' }}>{head.name}</span>
      <span className="shrink-0 whitespace-pre">{head.lines}</span>
      {warn && <TriangleAlert aria-hidden="true" className="ml-auto size-3.5 shrink-0 text-warning-foreground" />}
    </button>
    {open && <div id={bodyId} className="border-t border-border">
      <pre className="max-h-96 overflow-auto px-3 py-2 font-mono text-xs leading-5 text-foreground">{data.copy || ' '}</pre>
      {(status && status.tone !== 'ok') || opens || compares ? <div className="flex flex-wrap items-center gap-1.5 border-t border-border px-2 py-1">
        {status && status.tone !== 'ok' && <span className={cn('text-xs', warn ? 'text-warning-foreground' : 'text-muted-foreground')}>{status.label}{status.hint ? `. ${status.hint}` : ''}</span>}
        <span className="ml-auto flex items-center gap-1">
          {opens && <IconButton label="Open the file" icon={<FileCode aria-hidden="true" />} onClick={(event) => actions.openCode?.(target, event.currentTarget)} />}
          {compares && actions && <Dialog open={compare} onOpenChange={closeCompare}>
            {data.check.status === 'changed' && <IconButton label="Compare with the file now" icon={<GitCompare aria-hidden="true" />} onClick={() => setCompare(true)} />}
            <DialogPopup className="max-w-5xl" data-testid="answer-compare">
              <DialogHeader>
                <DialogTitle className="font-mono text-sm font-semibold">{data.title}</DialogTitle>
                <DialogDescription>{data.check.status === 'changed' ? 'The copy in the answer no longer matches the file. Lines that differ are marked.' : 'The file has changed since this view was opened.'}</DialogDescription>
              </DialogHeader>
              <DialogPanel><CompareCode data={data} /></DialogPanel>
              <DialogFooter variant="bare">
                {(data.check.status === 'changed' || data.check.status === 'matches' || data.check.status === 'moved') && (
                  <Button type="button" size="sm" variant="outline" data-testid="answer-open-file" onClick={() => { setCompare(false); actions.openCode?.(target, toggle.current); }}>Open the file</Button>
                )}
                <DialogClose render={<Button type="button" variant="ghost" size="sm" />}>Close</DialogClose>
              </DialogFooter>
            </DialogPopup>
          </Dialog>}
        </span>
      </div> : null}
    </div>}
  </div>;
}

/** A picture of an answer, opened large by a press; one that is missing says so, never a broken image. */
function PictureBlock({ id, data }: { id: string; data: Extract<AnswerCardData, { variant: 'picture' }> }) {
  const actions = useContext(BoardActionsContext);
  const [broken, setBroken] = useState<string | null>(null);
  const shown = data.src && broken !== data.src && actions;
  return <figure data-board-node data-id={id} data-answer-card="picture" className="scroll-my-3 space-y-1">
    {shown ? <button
      type="button"
      aria-label={`Open ${data.title}`}
      onClick={(event) => actions.openInReader({ path: data.src!, title: data.title, card: id }, event.currentTarget)}
      className="block w-full overflow-hidden rounded-md border border-border outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
    >
      <img src={pictureSrc(actions, data.src!)} alt="" decoding="async" draggable={false} onError={() => setBroken(data.src)} className="max-h-96 w-full object-contain" />
    </button> : <p role="status" className="break-all text-xs text-muted-foreground">Picture not found: {data.rawPath}</p>}
    {data.alt && <figcaption className="text-xs text-muted-foreground">{data.alt}</figcaption>}
  </figure>;
}

/** A diagram's source as a fenced Mermaid block, its fence longer than any run of backticks inside. */
function mermaidFence(source: string) {
  const longest = Math.max(0, ...Array.from(source.matchAll(/`+/g), (match) => match[0].length));
  const fence = '`'.repeat(Math.max(3, longest + 1));
  return `${fence}mermaid\n${source}\n${fence}`;
}

// The answer's own links: workspace files and pictures, read from the answer file's folder as the reader reads them
const AnswerLinksContext = createContext<MarkdownDocumentLinks | undefined>(undefined);

function Block({ card }: { card: AnswerCardDef }) {
  const { id, data } = card;
  const links = useContext(AnswerLinksContext);
  if (data.variant === 'code') return <CodeBlock id={id} data={data} />;
  if (data.variant === 'picture') return <PictureBlock id={id} data={data} />;
  // Drawn as the reader draws it, with its Source and Copy, by the same Markdown path
  if (data.variant === 'diagram') return <div data-board-node data-id={id} data-answer-card="diagram" className="scroll-my-3 text-sm"><ChatMarkdown content={mermaidFence(data.source)} document localImagesOnly /></div>;
  return <div data-board-node data-id={id} data-answer-card="text" className="scroll-my-3 text-sm leading-6 text-foreground"><ChatMarkdown content={data.text} links={links} document localImagesOnly /></div>;
}

/** Asks the AI to fix a diagram of the part with this heading, as the reader's Fix does. */
type FixDiagram = (heading: string | null, error: string) => void;

function Part({ part, onFixDiagram }: { part: AnswerPartView; onFixDiagram?: FixDiagram }) {
  const headingId = useId();
  const changed = partFreshness(part) === 'changed';
  return <section aria-labelledby={headingId} data-answer-part={part.rowId} className="space-y-3">
    <h3 id={headingId} className="flex items-center gap-1.5 text-base font-semibold text-foreground">
      <span className="min-w-0">{part.title}</span>
      {changed && <span role="img" aria-label="Code changed since this was written" title="Code changed since this was written" className="inline-flex shrink-0 text-warning-foreground">
        <TriangleAlert aria-hidden="true" className="size-3.5" />
      </span>}
    </h3>
    <DiagramFixContext value={onFixDiagram ? (error) => onFixDiagram(part.heading, error) : undefined}>
      {part.cards.map((card) => <Block key={card.id} card={card} />)}
    </DiagramFixContext>
  </section>;
}

export function AnswerDocument({ answer, covered = false, onRefresh, refreshRef, onRefreshFocus, onRefreshBlur, onFixDiagram }: {
  answer: AnswerView;
  /** A large reader is over the page, which is inert meanwhile: Chromium drops an inert box's scroll, so it is put back after. */
  covered?: boolean;
  onFixDiagram?: FixDiagram;
  /** Asks the AI to bring the copies up to date, as "Refresh this answer" did; absent when it can't be asked (read-only, no CLI). */
  onRefresh?: () => void;
  refreshRef?: Ref<HTMLButtonElement>;
  onRefreshFocus?: () => void;
  /** `moving`: the keyboard went somewhere else on the page, not away from it. */
  onRefreshBlur?: (moving: boolean) => void;
}) {
  const short = answer.parts.find((part) => part.heading === null);
  const parts = answer.parts.filter((part) => part !== short);
  const freshness = freshnessLine(answer);
  const scroller = useRef<HTMLDivElement>(null);
  const place = useRef(0);
  useLayoutEffect(() => {
    if (!covered && scroller.current && scroller.current.scrollTop !== place.current) scroller.current.scrollTop = place.current;
  }, [covered]);
  const actions = useContext(BoardActionsContext);
  const links = useMemo<MarkdownDocumentLinks | undefined>(() => {
    if (!actions) return undefined;
    const base = cardLinks(actions);
    const { openCode } = actions;
    return {
      ...base,
      documentPath: answer.path,
      // A link to a line opens the Code window there, as the reader's own links do; a file alone opens in the reader
      onOpenFile: (path, line, opener) => line && openCode ? openCode({ file: path, line }, opener ?? null) : base.onOpenFile(path, line, opener),
    };
  }, [actions, answer.path]);
  // The file itself, with its links and line notes, in the reader
  const readFile = actions && <IconButton
    label="Read the file in the reader"
    icon={<BookOpen aria-hidden="true" />}
    onClick={(event) => actions.openInReader({ path: answer.path, title: answer.question }, event.currentTarget)}
  />;
  return <AnchorsContext value={false}><AnswerLinksContext value={links}>
    <div
      ref={scroller}
      data-answer-document
      className="absolute inset-0 overflow-y-auto bg-background"
      onScroll={(event) => { if (!event.currentTarget.closest('[inert]')) place.current = event.currentTarget.scrollTop; }}
    >
      <article className="mx-auto max-w-2xl space-y-6 px-4 pb-12 pt-5">
        {(short || answer.summary) ? <section aria-label="In short" data-answer-part={short?.rowId} className="space-y-2 rounded-card border border-border bg-muted/40 px-4 py-3">
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs font-medium text-muted-foreground">In short</p>
            {readFile}
          </div>
          {short
            // A diagram above the first part can ask the AI to fix it too
            ? <DiagramFixContext value={onFixDiagram ? (error: string) => onFixDiagram(null, error) : undefined}>
              {short.cards.map((card) => <Block key={card.id} card={card} />)}
            </DiagramFixContext>
            : <div className="text-sm leading-6 text-foreground"><ChatMarkdown content={answer.summary} links={links} document localImagesOnly /></div>}
        </section>
          // An answer of named parts only still opens whole in the reader
          : readFile && <div className="flex justify-end">{readFile}</div>}
        {freshness && <p data-answer-freshness className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
          <span>{freshness}</span>
          {onRefresh && <>
            <span aria-hidden="true">·</span>
            <Button
              ref={refreshRef}
              type="button"
              size="xs"
              variant="ghost"
              className="h-6 px-1.5 text-xs"
              onFocus={onRefreshFocus}
              onBlur={(event) => onRefreshBlur?.(Boolean(event.relatedTarget))}
              aria-label="Refresh this answer"
              onClick={onRefresh}
            >Refresh</Button>
          </>}
        </p>}
        {parts.map((part) => <Part key={part.rowId} part={part} onFixDiagram={onFixDiagram} />)}
      </article>
    </div>
  </AnswerLinksContext></AnchorsContext>;
}
