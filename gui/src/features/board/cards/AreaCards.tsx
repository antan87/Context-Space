/**
 * An Area on the overview: a card, a small card or a line, by how much room there is.
 */

import { Fragment, useContext, useLayoutEffect, useRef, useState } from 'react';
import type { NodeProps } from '@xyflow/react';
import { ChevronDown, ChevronRight, ChevronUp, CircleCheck, Circle, CircleHelp, FileImage, FileText } from 'lucide-react';
import { cn } from '../../../lib/utils.js';
import { plainText } from '../../../lib/plainText.js';
import { artifactAuthorLabel } from '../../documents/artifactAuthor.js';
import { BoardActionsContext, pictureSrc } from '../boardActions.js';
import { fitNewsItems, newsButtonFit } from '../boardCountNav.js';
import { AREA_ROW, areaRowSecondaryRoom, MINI_STATUS_LINE, miniCountLine, miniShowsPicture } from '../overview/sizes.js';
import { areaCountItems } from '../boardCountNav.js';
import { areaCounts, areaFocusWord, foldLabel, isStepless, stepCountWidth, stepsText, textEm, waitingText } from '../areas/words.js';
import type { AreaData, AreaFoldNode, AreaMiniNode, AreaNode, AreaRowNode } from '../areas/types.js';
import { answerCountWords } from '../questionsArea.js';
import { Badge, FreshDot } from '../../../design/index.js';
import { Anchors, brickPress, hasDragSelection } from './cardParts.js';
import { summaryLabel } from '../summaryLabel.js';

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
