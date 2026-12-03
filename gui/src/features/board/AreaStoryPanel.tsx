/**
 * The inside of an Area of the plan, read as a story: on the left its steps as a list, top down (see `areaStory.ts`); on the
 * right one step, large, with everything it holds, so nothing has to be pressed to understand it. Resting the pointer on an
 * entry (or walking the list with ↑/↓) shows it for a while; a press (or Enter) keeps it. On a narrow Board the list and the
 * step take turns: a step is shown alone with "← All steps" above it, and Escape goes back to the list first.
 *
 * The cards are the Board's own (a note, a picture, a document, a commit, a waiting decision), drawn on the page without the
 * anchors of the canvas. Each sits in `[data-board-node][data-id]`, with the id the Board uses for it, so a jump, the reader and
 * the keyboard find it as they find a card on the canvas.
 */

import { useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ComponentType, type KeyboardEvent, type ReactNode } from 'react';
import type { NodeProps } from '@xyflow/react';
import { ChevronDown, ChevronLeft, ChevronRight, Terminal } from 'lucide-react';

import { ChatMarkdown } from '../../components/ChatMarkdown.js';
import { Badge, Button, FreshDot, StepCheck } from '../../design/index.js';
import { cn } from '../../lib/utils.js';
import { askCard } from './askText.js';
import { BoardActionsContext, cardLinks } from './boardActions.js';
import type { BoardArea } from './boardAreas.js';
import type { WorkspaceFileEntry } from './boardData.js';
import { isMadeFile } from './areaStoryArtifacts.js';
import { StoryPictures, StoryStepArtifacts } from './StoryArtifacts.js';
import type { CheckpointData, LaneCard } from './boardLayout.js';
import { waitingHeight } from './boardRows.js';
import { BoardCheckpoint, BoardCommit, BoardDocument, BoardFile, BoardNote, BoardPlaceholder, BoardUncommitted, DecisionNoticeScope } from './BoardNodes.js';
import { AnchorsContext } from './cards/cardParts.js';
import { dayText, isDocumentRow, isPictureItem, STORY_LIST_WIDTH, storyColumns, type AreaStoryView, type StoryEntry, type StoryGroup, type StorySection } from './areaStory.js';

/** How long the pointer rests on an entry before it is shown. */
const PEEK_MS = 220;

const CARD_OF: Partial<Record<LaneCard['type'], ComponentType<NodeProps>>> = {
  note: BoardNote as unknown as ComponentType<NodeProps>,
  file: BoardFile as unknown as ComponentType<NodeProps>,
  document: BoardDocument as unknown as ComponentType<NodeProps>,
  commit: BoardCommit as unknown as ComponentType<NodeProps>,
  uncommitted: BoardUncommitted as unknown as ComponentType<NodeProps>,
  placeholder: BoardPlaceholder as unknown as ComponentType<NodeProps>,
};

const nodeProps = (id: string, type: string, data: unknown, width?: number): NodeProps => ({
  id, type, data: data as Record<string, unknown>, width, selected: false, dragging: false, zIndex: 0, isConnectable: false,
  positionAbsoluteX: 0, positionAbsoluteY: 0, draggable: false, selectable: false, deletable: false,
} as unknown as NodeProps);

/** One of the Board's cards, on the page, where the Board can find it by its id. */
function StoryCard({ item, className }: { item: LaneCard; className?: string }) {
  const Card = CARD_OF[item.type];
  if (!Card) return null;
  const picture = isPictureItem(item);
  // Board cards reserve 16:10 for the picture above their description and byline. Plan-path pictures use 16:10 for the whole tile.
  const details = picture && Boolean((item.data as { details?: boolean }).details);
  return <div data-board-node data-id={item.id} data-node-type={item.type} className={cn('relative min-w-0 cursor-default scroll-my-3', picture && !details && 'aspect-[16/10]', className)} style={picture ? undefined : { height: item.height }}>
    <Card {...nodeProps(item.id, item.type, item.data)} />
  </div>;
}

/** What a list of things holds, drawn: pictures large (about 3 across at 1440), documents as rows, the rest as cards. */
function Things({ items, headingLevel = 3 }: { items: LaneCard[]; headingLevel?: 3 | 4 }) {
  const pictures = items.filter(isPictureItem);
  const rows = items.filter((item) => !isPictureItem(item) && isDocumentRow(item));
  const cards = items.filter((item) => !isPictureItem(item) && !isDocumentRow(item));
  const H = headingLevel === 3 ? 'h3' : 'h4';
  return <>
    {pictures.length > 0 && <section aria-label="Pictures" className="mt-5">
      <H className="story-h3">Pictures <span>{pictures.length}</span></H>
      {/* About 3 across at 1440 whether the workspace list is docked beside the Board or folded to its rail */}
      <div className="grid gap-3" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(214px, 1fr))' }}>
        {pictures.map((item) => <StoryCard key={item.id} item={item} />)}
      </div>
    </section>}
    {rows.length > 0 && <section aria-label="Documents" className="mt-5">
      <H className="story-h3">Documents <span>{rows.length}</span></H>
      <div className="flex max-w-[880px] flex-col gap-1.5">
        {rows.map((item) => <StoryCard key={item.id} item={item} />)}
      </div>
    </section>}
    {cards.length > 0 && <section aria-label={headingLevel === 3 ? cardsHeading(cards, true) : "Notes, files and commits"} className="mt-5">
      <H className="story-h3">{cardsHeading(cards, headingLevel === 3)} <span>{cards.length}</span></H>
      <div className="grid gap-3" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(300px, 1fr))' }}>
        {cards.map((item) => <StoryCard key={item.id} item={item} />)}
      </div>
    </section>}
  </>;
}

function cardsHeading(cards: LaneCard[], step: boolean): string {
  const kinds = new Set(cards.map((item) => item.type));
  if (kinds.size === 1 && kinds.has('commit')) return 'Commits';
  if (kinds.size === 1 && kinds.has('note')) return 'Notes';
  return step ? kinds.has('note') ? 'Notes and files' : 'Other files' : 'Notes, files and commits';
}

/** The lines under a step (often the person's own words), whole, as the reader shows Markdown. */
function Detail({ text, title }: { text: string; title: string }) {
  const actions = useContext(BoardActionsContext);
  const links = useMemo(() => actions && cardLinks(actions), [actions]);
  return <section aria-label={title} className="mt-5">
    <h3 className="story-h3">{title}</h3>
    <div className="story-detail max-w-[760px] break-words text-[14px] leading-[22px] text-foreground"><ChatMarkdown content={text} links={links ?? undefined} /></div>
  </section>;
}

const PILL: Record<StoryEntry['state'], { text: string; variant: 'success' | 'outline' | 'warning' | 'secondary' }> = {
  why: { text: 'About this Area', variant: 'outline' },
  waiting: { text: 'Waits for you', variant: 'warning' },
  current: { text: 'Now', variant: 'secondary' },
  next: { text: 'Open', variant: 'outline' },
  open: { text: 'Open', variant: 'outline' },
  done: { text: 'Done', variant: 'success' },
  loose: { text: 'Not tied to a step', variant: 'outline' },
};

/** A waiting decision, or the check, as the Board's own card: the answers, "All answers…", the dialog and the check run as they do on the canvas. */
function DecisionFrame({ area, entry, width, check }: { area: BoardArea; entry?: StoryEntry; width: number; check: boolean }) {
  const decisions = entry?.decision ? [entry.decision] : [];
  const hasCheck = check && area.check !== undefined && !area.data.done;
  const height = waitingHeight(decisions.length, false, hasCheck);
  const frameWidth = Math.max(280, Math.min(width, 720));
  const data: CheckpointData = {
    kind: area.kind === 'plan' ? 'plan' : 'checkpoint', open: true, openHeight: height, title: area.data.title, done: area.data.done,
    stepsDone: area.data.stepsDone, stepsTotal: area.data.stepsTotal, steps: [], moreSteps: 0, waiting: decisions, moreWaiting: 0,
    collapsible: false, waitingOnly: true, waitingExpanded: false,
    ...(hasCheck ? { check: area.check } : {}),
    ...(hasCheck && area.proof ? { proof: area.proof } : {}),
    ...(area.checkpointKey ? { checkpointKey: area.checkpointKey } : {}),
  } as CheckpointData;
  return <div data-board-node data-id={area.id} className="mt-4" style={{ width: frameWidth, maxWidth: '100%', height }}>
    <BoardCheckpoint {...(nodeProps(area.id, 'checkpoint', data, frameWidth) as unknown as Parameters<typeof BoardCheckpoint>[0])} />
  </div>;
}

/** The step (or decision, or what is tied to no step) shown large: its words, its state, what it holds and its lines, whole. */
function StoryStep({ area, entry, width, peeking, back, stepSectionRef, files, choices, choose }: {
  area: BoardArea; entry: StoryEntry; width: number; peeking: boolean; back?: ReactNode;
  files: readonly WorkspaceFileEntry[];
  choices: Record<string, string>;
  choose: (key: string, path: string) => void;
  stepSectionRef: (element: HTMLElement | null) => void | (() => void);
}) {
  const actions = useContext(BoardActionsContext);
  const titleId = useId();
  const pill = PILL[entry.state];
  const key = entry.stepKey;
  const busy = Boolean(key && actions?.busyStepKeys?.has(key));
  const stepError = key ? actions?.stepErrors?.[key] : undefined;
  const canSetNow = Boolean(key && actions?.setNow && !actions.readOnly && !entry.done && actions.nowKeys?.has(key));
  const isNow = Boolean(key && actions?.nowKey === key);
  const ask = () => {
    if (!actions?.askInCLI) return;
    if (entry.kind === 'decision' && entry.decision) actions.askInCLI(askCard({ kind: 'question', question: entry.decision.question, checkpoint: area.data.title }));
    else actions.askInCLI(askCard({ kind: 'step', title: entry.kind === 'step' ? `${entry.label ? `${entry.label}: ` : ''}${entry.title}` : `${entry.title} (${area.data.title})`, ...(key ? { id: key } : {}), checkpoint: area.data.title }));
  };
  const meta = [
    entry.heading ? `under ${entry.heading}` : '',
    entry.doneAt ? `done ${dayText(entry.doneAt)}` : '',
    entry.sha ?? '',
  ].filter(Boolean);
  // The step's own line, as the plan writes it (its links, its commit, its packet), when the heading says less than it (a short heading,
  // or a title without those); then the lines under it
  const line = entry.kind === 'step' && (entry.headline || (entry.text && entry.text.trim() !== `${entry.label ? `${entry.label}: ` : ''}${entry.title}`))
    ? (entry.text ?? entry.title) : undefined;
  const planText = [line, entry.detail].filter(Boolean).join('\n\n');
  const words = planText ? <Detail text={planText} title="In the plan" /> : null;
  const hasCheck = entry.kind === 'step' && Boolean(key);
  return <section ref={stepSectionRef} aria-labelledby={titleId} data-story-step={entry.id} className="@container mx-auto w-full max-w-[1180px]">
    <p className="h-5 text-[12.5px] leading-5 text-muted-foreground" aria-live="polite">{peeking ? 'Showing while the pointer rests · press the step to keep it here' : ''}</p>
    {back}
    {/* The tick box stays beside the heading; the state and the buttons go under the heading where the step is narrow */}
    <header className={cn('grid items-start gap-x-3 gap-y-2', hasCheck ? 'grid-cols-[auto_minmax(0,1fr)] @[44rem]:grid-cols-[auto_minmax(0,1fr)_auto]' : 'grid-cols-[minmax(0,1fr)] @[44rem]:grid-cols-[minmax(0,1fr)_auto]')}>
      {entry.kind === 'step' && key && <StepCheck
        testId={`step-checkbox-${key}`}
        checked={Boolean(entry.done)}
        label={entry.done ? `Mark "${entry.title}" not done` : `Mark "${entry.title}" done`}
        title={stepError ?? (entry.done ? 'Mark not done' : 'Mark done')}
        disabled={!actions?.toggleStep || busy || Boolean(actions?.readOnly)}
        busy={busy}
        pressable={Boolean(actions?.toggleStep)}
        className="mt-0.5"
        onToggle={() => { void actions?.toggleStep?.(key, !entry.done, entry.text ?? entry.title, entry.rev); }}
      />}
      <h2 id={titleId} tabIndex={-1} data-board-node data-id={entry.id} data-row-fallback className={cn('min-w-0 text-[18px] font-semibold leading-[26px] text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring', entry.kind === 'decision' && 'min-h-[52px]')}>
        {entry.label && <><span className="mr-2 font-mono text-[14px] font-medium text-muted-foreground">{entry.label}</span>{' '}</>}
        {entry.headline ?? entry.title}
      </h2>
      <div className={cn('flex flex-wrap items-center gap-2', hasCheck ? 'col-start-2 @[44rem]:col-start-3 @[44rem]:row-start-1' : '@[44rem]:col-start-2 @[44rem]:row-start-1')}>
        <Badge variant={pill.variant}>{pill.text}</Badge>
        {canSetNow && <Button size="sm" variant="outline" className="text-[12.5px]" data-testid="story-step-now" onClick={() => { void actions?.setNow?.(isNow ? null : key!); }}>{isNow ? 'Stop working on this' : 'Work on this now'}</Button>}
        {actions?.askInCLI && !actions.readOnly && entry.kind !== 'loose' && <Button size="sm" variant="outline" className="gap-1.5 text-[12.5px]" onClick={ask}><Terminal aria-hidden="true" className="size-3.5" />Ask about this</Button>}
      </div>
    </header>
    {stepError && <p role="alert" className="mt-1 text-[12.5px] text-destructive">{stepError}</p>}
    {(meta.length > 0 || entry.fresh > 0) && <p className="mt-1 flex flex-wrap gap-x-3 text-[12.5px] leading-5 text-muted-foreground">
      {entry.fresh > 0 && <span className="inline-flex items-center font-medium text-foreground"><FreshDot inline />{entry.fresh} new since you last looked</span>}
      {meta.map((part) => <span key={part}>{part}</span>)}
    </p>}
    {entry.kind === 'why' && <>
      {entry.detail && <Detail text={entry.detail} title="In the plan" />}
      {entry.outcome && <Detail text={entry.outcome} title="Outcome" />}
      <DecisionFrame area={area} width={width} check />
    </>}
    {entry.kind === 'decision' && <>
      {entry.detail && <Detail text={entry.detail} title="Why it is asked" />}
      <DecisionFrame area={area} entry={entry} width={width} check={false} />
    </>}
    {entry.kind === 'step' && <>
      {/* What the step is, right under its meta line and before its pictures, documents and commits (AS1 fix 1, C1) */}
      {words}
      <StoryPictures tiles={entry.pictures ?? []} choices={choices} onChoose={choose} />
      <StoryStepArtifacts entry={entry} files={files} showEmpty={entry.items.length === 0 && !planText} />
      <Things items={entry.items.filter((item) => item.type !== 'commit' && !isPictureItem(item) && !isMadeFile(item))} />
    </>}
    {entry.kind === 'loose' && (entry.sections ?? []).map((section) => <LooseSection key={section.id} section={section} />)}
  </section>;
}

function LooseSection({ section }: { section: StorySection }) {
  return <section aria-label={section.title} className="mt-6" data-board-node data-id={section.id}>
    <h3 className="story-h3 !text-[13px]">{section.title}{section.caption && <span>{section.caption}</span>}</h3>
    {section.warning && <p role="note" className="mb-2 text-[12.5px] text-warning-foreground">{section.warning}</p>}
    <Things items={section.items} headingLevel={4} />
  </section>;
}

const STATUS_CLASS: Record<StoryEntry['state'], string> = {
  why: 'border-0 text-muted-foreground',
  waiting: 'rounded-full border-warning text-warning-foreground font-bold',
  current: 'border-primary bg-primary/20',
  next: 'border-primary',
  open: 'border-muted-foreground/60',
  done: 'border-success bg-success text-background',
  loose: 'border-dashed border-muted-foreground/60',
};

function StatusMark({ entry }: { entry: StoryEntry }) {
  return <span aria-hidden="true" className={cn('mt-px grid size-[18px] shrink-0 place-items-center rounded border-[1.5px] text-[12px] leading-none', STATUS_CLASS[entry.state])}>
    {entry.state === 'done' ? '✓' : entry.state === 'waiting' ? '?' : entry.state === 'why' ? 'i' : entry.state === 'current' ? '●' : ''}
  </span>;
}

const stateWords: Record<StoryEntry['state'], string> = { why: '', waiting: 'Waits for you: ', current: 'Now: ', next: '', open: '', done: 'Done: ', loose: '' };

const RAIL_TONE: Partial<Record<StoryEntry['state'], string>> = {
  done: 'bg-success/15',
  current: 'bg-primary/20',
  next: 'bg-primary/10',
  waiting: 'bg-warning/20',
};
const RAIL_MARK: Partial<Record<StoryEntry['state'], string>> = { done: '✓', current: '●', next: '→', waiting: '?' };

function revealRailButton(rail: HTMLElement, button: HTMLElement) {
  // Move only the rail. scrollIntoView would also bring the surrounding Board to the top.
  const viewport = rail.getBoundingClientRect();
  const target = button.getBoundingClientRect();
  const left = target.left - viewport.left - 4;
  const right = target.right - viewport.left + 4 - rail.clientWidth;
  rail.scrollLeft += left < 0 ? left : Math.max(0, right);
}

function revealActiveRailButton(rail: HTMLDivElement) {
  const active = document.activeElement;
  const target = active instanceof HTMLElement && rail.contains(active) ? active
    : rail.querySelector<HTMLElement>('[aria-current="step"]');
  if (target) revealRailButton(rail, target);
}

function StepRail({ entries, listed, keptId, onKeep }: {
  entries: StoryEntry[]; listed: StoryEntry[]; keptId: string | null; onKeep: (id: string) => void;
}) {
  const railRef = useRef<HTMLDivElement>(null);
  const items = listed.filter(({ kind }) => kind === 'step' || kind === 'decision');
  const keptIndex = items.findIndex(({ id }) => id === keptId);
  const [focusId, setFocusId] = useState<string | null>(null);
  const focusIndex = items.findIndex(({ id }) => id === focusId);
  const tabIndex = focusIndex >= 0 ? focusIndex : Math.max(0, keptIndex);

  const hasItems = items.length > 0;
  const selected = items[keptIndex]?.id;
  useLayoutEffect(() => {
    const rail = railRef.current;
    if (rail) revealActiveRailButton(rail);
  }, [selected]);

  useLayoutEffect(() => {
    const rail = railRef.current;
    if (!rail) return;
    const observer = new ResizeObserver(() => revealActiveRailButton(rail));
    observer.observe(rail);
    return () => observer.disconnect();
  }, [hasItems]);

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const buttons = Array.from(event.currentTarget.querySelectorAll('button'));
    const index = buttons.findIndex((button) => button === event.target);
    if (index < 0) return;
    let at: number;
    switch (event.key) {
      case 'ArrowLeft': at = Math.max(0, index - 1); break;
      case 'ArrowRight': at = Math.min(buttons.length - 1, index + 1); break;
      case 'Home': at = 0; break;
      case 'End': at = buttons.length - 1; break;
      default: return;
    }
    event.preventDefault();
    buttons[at]?.focus({ preventScroll: true });
  }

  if (!hasItems) return null;
  const steps = entries.filter(({ kind }) => kind === 'step');
  return <nav aria-label="Area step rail" className="shrink-0 border-b border-border/60 px-3 py-1.5">
    <div ref={railRef} className="flex items-center gap-1 overflow-x-auto p-1" onKeyDown={onKeyDown}
      onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setFocusId(null); }}>
      {items.map((entry, index) => {
        const kept = index === keptIndex;
        const mark = RAIL_MARK[entry.state] ?? '–';
        const title = [entry.label, entry.title].filter(Boolean).join(' · ');
        const label = `${title} (${PILL[entry.state].text})`;
        return <Button key={entry.id} data-story-rail-entry={entry.id} type="button" size="xs" variant="ghost"
          aria-label={label} title={label} aria-current={kept ? 'step' : undefined} tabIndex={index === tabIndex ? 0 : -1}
          className={cn('h-6 min-w-6 grow gap-1 rounded-sm border border-transparent px-1.5 font-mono text-xs',
            RAIL_TONE[entry.state] ?? 'bg-muted text-muted-foreground',
            kept && 'border-primary ring-1 ring-primary')}
          onClick={() => onKeep(entry.id)}
          onFocus={(event) => {
            setFocusId(entry.id);
            revealRailButton(event.currentTarget.parentElement!, event.currentTarget);
          }}>
          <span aria-hidden="true">{mark}</span>
          {entry.label && <span aria-hidden="true">{entry.label}</span>}
        </Button>;
      })}
    </div>
    {steps.length > 0 && <p className="px-1 text-xs tabular-nums text-muted-foreground">
      {steps.filter(({ done }) => done).length} of {steps.length} steps done
    </p>}
  </nav>;
}

/** One entry of the list: its state, its whole short title (up to 3 lines) and one quiet line of what it holds. */
function EntryButton({ entry, kept, shown, focusable, onKeep, canPeek, onPeek, onFocusEntry, register }: {
  entry: StoryEntry; kept: boolean; shown: boolean; focusable: boolean;
  onKeep: (id: string) => void; canPeek: () => boolean; onPeek: (id: string) => void; onFocusEntry: (id: string) => void;
  register: (id: string, element: HTMLButtonElement | null) => void;
}) {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  const thumbs = entry.group === 'finished' ? entry.items.filter(isPictureItem).slice(0, 4) : [];
  return <button
    ref={(element) => register(entry.id, element)}
    type="button"
    role="option"
    aria-selected={kept}
    data-story-entry={entry.id}
    tabIndex={focusable ? 0 : -1}
    onClick={() => onKeep(entry.id)}
    onFocus={() => onFocusEntry(entry.id)}
    onMouseEnter={() => {
      if (timer.current) clearTimeout(timer.current);
      if (canPeek()) timer.current = setTimeout(() => { if (canPeek()) onPeek(entry.id); }, PEEK_MS);
    }}
    onMouseLeave={() => { if (timer.current) clearTimeout(timer.current); }}
    className={cn(
      'grid w-full grid-cols-[22px_minmax(0,1fr)] gap-x-2 gap-y-0.5 rounded-lg border border-transparent p-2 text-left outline-none transition-colors hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring',
      kept && 'border-primary/45 bg-primary/10',
      shown && !kept && 'bg-accent/50',
    )}
  >
    <StatusMark entry={entry} />
    <span className={cn('line-clamp-3 break-words text-[14px] leading-5 text-foreground', entry.state === 'open' || entry.state === 'done' ? 'font-medium' : 'font-semibold')}>
      <span className="sr-only">{stateWords[entry.state]}</span>
      {entry.label && <><span className="mr-1.5 font-mono text-[12.5px] font-medium text-muted-foreground">{entry.label}</span>{' '}</>}
      <span>{entry.title}</span>
    </span>
    <span className="col-start-2 flex flex-wrap gap-x-2 text-[12.5px] leading-4 text-muted-foreground">
      {entry.fresh > 0 && <span className="inline-flex items-center font-medium text-foreground"><FreshDot inline />{entry.fresh} new</span>}
      {entry.meta && <span>{entry.meta}</span>}
    </span>
    {thumbs.length > 0 && <span aria-hidden="true" className="col-start-2 mt-1.5 flex gap-1">
      {thumbs.map((item) => <StoryThumb key={item.id} item={item} />)}
    </span>}
  </button>;
}

function StoryThumb({ item }: { item: LaneCard }) {
  const actions = useContext(BoardActionsContext);
  const path = (item.data as { path?: string }).path;
  const [broken, setBroken] = useState(false);
  if (!path || !actions || broken) return null;
  return <img src={`/api/workspace/${encodeURIComponent(actions.workspaceId)}/documents/file?name=${encodeURIComponent(path)}`} alt="" loading="lazy" decoding="async" draggable={false}
    onError={() => setBroken(true)} className="h-10 w-16 rounded border border-border object-cover object-left-top" />;
}

export interface AreaStoryPanelProps {
  area: BoardArea;
  story: AreaStoryView;
  /** An explicit choice from a press, a jump or Back. On a narrow Board it opens the step view. */
  kept: string | null;
  /** The entry to keep showing through live changes, even before an explicit choice. */
  keptId: string | null;
  onKeep: (id: string) => void;
  /** The room the story has, in px (what a reader docked beside it leaves). */
  width: number;
  /** A jump into the story that is under way (its request number): the step kept is shown, also on a narrow Board showing its list. */
  reveal?: number | null;
  targetCard: string | null;
  files: readonly WorkspaceFileEntry[];
}

export function AreaStoryPanel({ area, story, kept, keptId, onKeep, width, reveal, targetCard, files }: AreaStoryPanelProps) {
  const listId = useId();
  const [peek, setPeek] = useState<string | null>(null);
  const [earlierOpen, setEarlierOpen] = useState(false);
  const [looseOpen, setLooseOpen] = useState(false);
  // On a narrow Board the list shows first, unless the story opens on a kept entry (a jump, Back): then that step shows
  const [reading, setReading] = useState(() => kept !== null);
  const narrow = storyColumns(width) === 1;
  const peekEntry = peek === null ? undefined : story.entries.find((entry) => entry.id === peek);
  if (peek !== null && !peekEntry) setPeek(null);
  const shownId = peekEntry?.id ?? keptId;
  const shown = story.entries.find((entry) => entry.id === shownId) ?? null;
  const [selection, setSelection] = useState<{ step: string | null; target: string | null; paths: Record<string, string> }>({
    step: null, target: null, paths: {},
  });
  const choices = selection.step === shownId ? selection.paths : {};
  // A jump or a Reader move can name a variant whose chip was not picked. Refetches do not change the choice.
  if (selection.step !== shownId || selection.target !== targetCard) {
    const tile = targetCard ? shown?.pictures?.find((item) => item.variants.some((variant) => variant.ids.includes(targetCard))) : undefined;
    const variant = targetCard && tile?.variants.find((item) => item.ids.includes(targetCard));
    setSelection({ step: shownId, target: targetCard, paths: tile && variant ? { ...choices, [tile.key]: variant.path } : choices });
  }
  const choose = (key: string, path: string) => setSelection((current) => ({ ...current, paths: { ...current.paths, [key]: path } }));
  // File keys change with the question. Database keys stay fixed, so include the text in the view key.
  const viewKey = shown?.decision ? JSON.stringify([shown.id, shown.decision.question]) : shownId;
  const buttons = useRef(new Map<string, HTMLButtonElement>());
  const register = useCallback((id: string, element: HTMLButtonElement | null) => {
    if (element) buttons.current.set(id, element); else buttons.current.delete(id);
  }, []);
  const storyRef = useRef<HTMLDivElement>(null);
  const stepRef = useRef<HTMLDivElement>(null);
  const detachedWithFocus = useRef(false);
  const stepSectionRef = useCallback((element: HTMLElement | null) => {
    if (!element) return;
    // React detaches the ref before removing the controls from the DOM.
    return () => {
      const active = document.activeElement;
      // An answer in flight owns focus for this whole question view.
      if (!element.hasAttribute('data-answer-focus') && element.contains(active)) detachedWithFocus.current = true;
    };
  }, []);
  // Keep the shown step while it holds focus or an answer is saving.
  const canPeek = useCallback(() => {
    return !stepRef.current?.contains(document.activeElement) && !storyRef.current?.hasAttribute('data-saving-answers');
  }, []);

  // A step kept from outside (a jump, Back) is shown alone on a narrow Board, so what was jumped to is there
  const lastKept = useRef(kept);
  useEffect(() => {
    if (kept !== lastKept.current && kept) setReading(true);
    lastKept.current = kept;
  }, [kept]);
  useEffect(() => { if (reveal) setReading(true); }, [reveal]);
  // Keep the large step mounted as a Reader docks beside it and narrows the story.
  const [wasNarrow, setWasNarrow] = useState(narrow);
  if (narrow !== wasNarrow) {
    setWasNarrow(narrow);
    if (narrow) setReading(true);
  }
  // A kept or previewed entry opens its fold.
  const keptGroup = story.entries.find((entry) => entry.id === keptId)?.group;
  const earlierShown = earlierOpen || keptGroup === 'earlier' || peekEntry?.group === 'earlier';
  const looseShown = looseOpen || keptGroup === 'loose' || peekEntry?.group === 'loose';
  // A new step starts at the top.
  useLayoutEffect(() => { if (stepRef.current) stepRef.current.scrollTop = 0; }, [shownId]);
  // If removing the old view took focus with it, put focus on the heading.
  useLayoutEffect(() => {
    const hadFocus = detachedWithFocus.current;
    detachedWithFocus.current = false;
    if (hadFocus && document.activeElement === document.body) {
      stepRef.current?.querySelector('h2')?.focus({ preventScroll: true });
    }
  }, [viewKey, narrow, reading]);
  // When the story changes width (a reader docks beside it, or leaves), the step is laid out again: what has the keyboard stays in view
  useLayoutEffect(() => {
    const keepInView = () => {
      const active = document.activeElement;
      if (active instanceof HTMLElement && active !== stepRef.current && stepRef.current?.contains(active)) active.scrollIntoView({ block: 'nearest' });
    };
    keepInView();
    // Once more after the next frame: pictures and the reader's leaving settle the layout a little later
    const frame = requestAnimationFrame(keepInView);
    return () => cancelAnimationFrame(frame);
  }, [width]);

  const listed = story.entries.filter((entry) =>
    (entry.group !== 'earlier' || earlierShown) && (entry.group !== 'loose' || looseShown));
  const keep = useCallback((id: string) => {
    setPeek(null);
    onKeep(id);
    setReading(true);
    // On a narrow Board the list gives way to the step: the keyboard goes to its heading
    if (narrow) requestAnimationFrame(() => stepRef.current?.querySelector<HTMLElement>('h2')?.focus({ preventScroll: true }));
  }, [onKeep, narrow]);
  const onListKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp' && event.key !== 'Home' && event.key !== 'End') return;
    const current = (event.target as HTMLElement).closest<HTMLElement>('[data-story-entry]')?.dataset.storyEntry ?? shownId;
    const at = listed.findIndex((entry) => entry.id === current);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? listed.length - 1 : Math.max(0, Math.min(listed.length - 1, at + (event.key === 'ArrowDown' ? 1 : -1)));
    const target = listed[next];
    if (!target) return;
    event.preventDefault();
    buttons.current.get(target.id)?.focus({ preventScroll: false });
  };
  const backToList = () => {
    setReading(false);
    setPeek(null);
    requestAnimationFrame(() => (keptId ? buttons.current.get(keptId) : null)?.focus({ preventScroll: false }));
  };

  const listPart = (label: string, groups: StoryGroup[], headed = true) => groups.length === 0 ? null : <div role="listbox" aria-label={label} aria-orientation="vertical" onKeyDown={onListKey}>
    {groups.map((group) => {
      const headId = `${listId}-${group.id}`;
      return <div key={group.id} role="group" aria-labelledby={headed ? headId : undefined} aria-label={headed ? undefined : group.title}>
        {headed && <div id={headId} className="flex justify-between px-2 pb-1 pt-3 text-[12.5px] font-medium text-muted-foreground">
          <span>{group.title}</span><span className="tabular-nums">{group.entries.length}</span>
        </div>}
        {group.entries.map((entry) => <EntryButton key={entry.id} entry={entry} kept={entry.id === keptId} shown={entry.id === shownId}
          focusable={entry.id === keptId} onKeep={keep} canPeek={canPeek} onPeek={setPeek} onFocusEntry={(id) => { if (id !== keptId) setPeek(id); }} register={register} />)}
      </div>;
    })}
  </div>;

  const showList = !narrow || !reading;
  const showStep = !narrow || reading;
  const back = narrow ? <Button data-story-back size="xs" variant="ghost" className="mb-2 -ml-1 gap-1 text-[12.5px] text-primary" onClick={backToList}><ChevronLeft aria-hidden="true" className="size-3.5" />All steps</Button> : null;
  const fold = (id: 'earlier' | 'loose', testId: string, label: string, expanded: boolean, toggle: () => void) => {
    const group = story.groups.find((group) => group.id === id);
    if (!group) return null;
    const count = id === 'loose'
      ? group.entries.flatMap((entry) => entry.items).filter((item) => item.type !== 'placeholder').length
      : group.entries.length;
    return <>
      <div className="flex items-center justify-between px-2 pb-1 pt-3 text-[12.5px] font-medium text-muted-foreground">
        <button type="button" aria-expanded={expanded} data-testid={testId} onClick={toggle}
          className="-ml-1 flex min-h-6 items-center gap-1 rounded px-1 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
          {expanded ? <ChevronDown aria-hidden="true" className="size-3.5" /> : <ChevronRight aria-hidden="true" className="size-3.5" />}
          {group.title}
        </button>
        <span className="tabular-nums">{count}</span>
      </div>
      {expanded && listPart(label, [group], false)}
    </>;
  };
  const shownStep = shown
    ? <StoryStep key={viewKey} stepSectionRef={stepSectionRef} area={area} entry={shown} width={Math.max(0, (narrow ? width - 24 : width - STORY_LIST_WIDTH - 48))} peeking={shown.id !== keptId} back={back} files={files} choices={choices} choose={choose} />
    : <div className="p-6 text-[13px] text-muted-foreground">
      {back}
      <h2 tabIndex={-1} data-row-fallback>Nothing in this Area yet.</h2>
      <p>Add a step or a note from the header.</p>
    </div>;

  return <AnchorsContext value={false}>
    <div ref={storyRef} data-area-story data-columns={narrow ? 1 : 2} className="absolute inset-0 flex min-h-0 flex-col bg-background">
      <StepRail entries={story.entries} listed={listed} keptId={keptId} onKeep={keep} />
      <div className={cn('grid min-h-0 min-w-0 flex-1', narrow ? 'grid-cols-1' : 'grid-cols-[320px_minmax(0,1fr)]')}>
        {showList && <nav aria-label="Steps of this Area" className={cn('min-h-0 overflow-y-auto px-2 pb-6 pt-1', !narrow && 'border-r border-border/60')}
          onMouseLeave={() => setPeek(null)}
          onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setPeek(null); }}>
          <div className={cn(narrow && 'mx-auto max-w-[760px]')}>
            {listPart('Steps', story.groups.filter((group) => group.id !== 'earlier' && group.id !== 'loose'))}
            {fold('earlier', 'story-done-earlier', 'Steps done earlier', earlierShown, () => setEarlierOpen((open) => !open))}
            {fold('loose', 'story-not-tied', 'Not tied to a step', looseShown, () => setLooseOpen((open) => !open))}
          </div>
        </nav>}
        {showStep && <div ref={stepRef} className={cn('min-h-0 overflow-y-auto pb-10 pt-3', narrow ? 'px-3' : 'px-6')} data-story-view
          // Whatever gets the keyboard is brought into view, also when it was given back without scrolling (a reader that closed, a jump)
          onFocus={(event) => {
            const target = event.target as HTMLElement;
            if (target === stepRef.current) return;
            target.scrollIntoView?.({ block: 'nearest' });
            // Once more after the next frame, for a layout that settles after the keyboard arrived (a reader closing beside the story)
            requestAnimationFrame(() => { if (document.activeElement === target) target.scrollIntoView?.({ block: 'nearest' }); });
          }}>
          {shown?.kind === 'decision' ? <DecisionNoticeScope>{shownStep}</DecisionNoticeScope> : shownStep}
        </div>}
      </div>
    </div>
  </AnchorsContext>;
}
