import { useContext, useId, useState } from 'react';
import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { ClipboardList, FileImage, FileText, ListTodo, MessageSquareText } from 'lucide-react';
import { classifyMarkdownLink } from '../../components/markdownLinks.js';
import { Button, CARD_FOCUS, chipClass, foldSurface, FreshDot, KIND_ICON } from '../../design/index.js';
import { apiFetch } from '../../lib/api/client.js';
import { cn } from '../../lib/utils.js';
import type { DocumentPreviewData } from '../work-guidance/DocumentPreview.js';
import { boardCardId } from '../../lib/content/askText.js';
import { BoardActionsContext, BoardReadingContext, bylineText, pictureSrc, type ReaderTarget } from './boardActions.js';
import type { WorkspaceFileEntry } from './boardData.js';
import type { FileCardData } from './boardLayout.js';
import { CommitNoteMarker } from './cards/CommitCards.js';
import { AskCompact, hasDragSelection } from './cards/cardParts.js';
import type { StoryEntry } from './areaStory.js';
import { FINE_TUNING, madeInStep, pictureCounts, type MadeRow, type PictureTile } from './areaStoryArtifacts.js';
import { readStoryEvidence, type EvidenceRecord } from './areaStoryEvidence.js';
import { normalizeWorkspaceFilePath, stepWorkspaceFileNodeId } from './workspaceFilesArea.js';

/** Other original cards represented by a single story control. Escape whitespace for matching as attribute tokens. */
function aliases(ids: readonly string[]) {
  return ids.length ? ids.map(encodeURIComponent).join(' ') : undefined;
}

function Moment({ tile, selected, onChoose }: { tile: PictureTile; selected?: string; onChoose: (path: string) => void }) {
  const actions = useContext(BoardActionsContext);
  const reading = useContext(BoardReadingContext);
  const titleId = useId();
  const filenameId = useId();
  const [broken, setBroken] = useState<string | null>(null);
  const variant = tile.variants.find((item) => item.path === selected) ?? tile.variants[0]!;
  const data = variant.item.data as FileCardData;
  const id = tile.variants[0]!.item.id;
  const alternateIds = tile.variants.flatMap((item) => item.ids).filter((alias) => alias !== id);
  return <div data-board-node data-id={id} data-story-aliases={aliases(alternateIds)} data-node-type="file" className="min-w-0 scroll-my-3">
    <article aria-labelledby={titleId} aria-describedby={filenameId} aria-current={reading && tile.variants.some((item) => item.ids.includes(reading)) ? 'true' : undefined} className={cn('group relative min-w-0 rounded-card border border-border bg-card', CARD_FOCUS)}>
      <button type="button" data-card-main aria-label={`Open ${tile.title}`} aria-describedby={filenameId}
        className="flex aspect-[16/10] w-full cursor-pointer items-center justify-center overflow-hidden rounded-t-card bg-muted hover:opacity-90 focus-visible:outline-2 focus-visible:outline-ring"
        onClick={(event) => actions?.openInReader({
          path: data.path, title: data.title, card: variant.item.id, stepKey: data.step, text: data.text,
          ...(data.details ? { byline: bylineText(data) } : {}),
        }, event.currentTarget)}>
        {actions && broken !== variant.path ? <img src={pictureSrc(actions, data.path)} alt={tile.title} loading="lazy" decoding="async"
          draggable={false} className="size-full object-cover" onError={() => setBroken(variant.path)} />
          : <span className="flex flex-col items-center gap-1 text-xs text-muted-foreground"><FileImage aria-hidden="true" className="size-6" />Picture</span>}
      </button>
      <span id={filenameId} className="sr-only">{variant.filename}</span>
      <div className="min-w-0 px-2.5 py-2">
        <div className="flex items-baseline">
          {tile.fresh && <><FreshDot inline /><span className="sr-only">New since you looked</span></>}
          <h4 id={titleId} className="min-w-0 break-words text-sm font-semibold leading-5">{tile.title}</h4>
        </div>
        {data.archived && <span className="text-xs text-muted-foreground">Archived</span>}
        {data.pinned && <span className="text-xs text-muted-foreground">Pinned</span>}
        {tile.variants.length > 1 ? <div role="group" aria-label="Sizes and themes" className="mt-1.5 flex flex-wrap gap-1.5">
          {tile.variants.map((choice) => <button type="button" key={choice.path} data-story-variant aria-pressed={choice === variant}
            className={cn(chipClass({ selected: choice === variant }), 'text-xs')} onClick={() => onChoose(choice.path)}>{choice.label}</button>)}
        </div> : variant.label && <span className="mt-1.5 inline-block rounded-chip border border-dashed border-border px-2.5 py-1 text-xs text-muted-foreground">{variant.label}</span>}
      </div>
      <AskCompact card={{ kind: 'file', id: boardCardId(variant.item.id), title: data.title, path: data.path }} label={data.title || data.path} className="right-1.5 top-1.5" />
    </article>
  </div>;
}

export function StoryPictures({ tiles, choices, onChoose }: {
  tiles: PictureTile[]; choices: Record<string, string>; onChoose: (key: string, path: string) => void;
}) {
  if (!tiles.length) return null;
  return <section aria-label="What it looks like" className="mt-5">
    <h3 className="story-h3 flex-wrap">What it looks like <span>· {pictureCounts(tiles)}</span></h3>
    <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,214px),1fr))] items-start gap-3">
      {tiles.map((tile) => <Moment key={tile.key} tile={tile} selected={choices[tile.key]} onChoose={(path) => onChoose(tile.key, path)} />)}
    </div>
  </section>;
}

const MARK = { Packet: ClipboardList, Evidence: FileText, Mock: KIND_ICON.html, Commit: KIND_ICON.commit,
  Reviews: MessageSquareText, Document: FileText, 'Left for later': ListTodo } as const;

function MadeThing({ row }: { row: MadeRow }) {
  const actions = useContext(BoardActionsContext);
  const reading = useContext(BoardReadingContext);
  const nameId = useId();
  const { ids, target } = row.targets[0]!;
  const id = ids[0] ?? target.card ?? row.id;
  const Icon = MARK[row.kind];
  const commit = target.commit;
  const reviews = row.kind === 'Reviews';
  return <div data-board-node data-id={id} data-story-aliases={aliases(ids.slice(1))} data-node-type={commit ? 'commit' : 'file'} className="min-w-0 scroll-my-3">
    <article aria-labelledby={nameId} aria-current={reading && row.targets.some((item) => item.ids.includes(reading)) ? 'true' : undefined}
      className={cn(foldSurface(false, { hover: false }), CARD_FOCUS, 'group relative flex min-w-0 flex-wrap items-center gap-x-2 !px-0')}>
      <Button type="button" variant="ghost" data-card-main aria-label={`Open ${commit ? target.title : row.name}`}
        className="h-auto min-h-12 min-w-0 flex-1 select-text justify-start gap-2.5 whitespace-normal px-3 py-2 pr-10 text-left font-normal hover:bg-row-hover"
        onClick={(event) => { if (!hasDragSelection(event.currentTarget, event)) actions?.openInReader(target, event.currentTarget); }}>
        <span className="grid size-7 shrink-0 place-items-center self-start rounded-md bg-muted text-muted-foreground"><Icon aria-hidden="true" className="size-4" /></span>
        <span className="grid min-w-0 gap-0.5">
          <span id={reviews ? nameId : undefined} className="text-xs leading-4 text-muted-foreground">{reviews && row.fresh && <FreshDot inline />}{row.kind}</span>
          {!reviews && <span id={nameId} className="break-words text-sm font-medium leading-5">{row.fresh && <FreshDot inline />}{row.name}</span>}
          {row.meta && <span className="break-words text-xs leading-4 text-muted-foreground">{row.meta}</span>}
          {row.archived && <span className="text-xs text-muted-foreground">Archived</span>}
          {row.pinned && <span className="text-xs text-muted-foreground">Pinned</span>}
        </span>
      </Button>
      {reviews && <div className="flex flex-wrap items-center gap-1 px-3 pb-2 sm:pb-0 sm:pr-10" role="group" aria-label="Reviews">
        {row.targets.map(({ ids: reviewIds, target: review }, index) => <span key={review.path} className="flex items-center gap-1"
          data-board-node={index > 0 ? '' : undefined} data-id={index > 0 ? reviewIds[0] : undefined}
          data-story-aliases={index > 0 ? aliases(reviewIds.slice(1)) : undefined} data-node-type={index > 0 ? 'file' : undefined}>
          {index > 0 && <span aria-hidden="true" className="text-xs text-muted-foreground">{' · '}</span>}
          <Button type="button" variant="outline" size="xs" className="text-xs" aria-label={`Open review ${index + 1}`}
            onClick={(event) => actions?.openInReader(review, event.currentTarget)}>{index + 1}</Button>
        </span>)}
      </div>}
      {commit && <CommitNoteMarker id={id} subject={target.title} commit={commit} />}
      {commit && actions && row.pictures && row.pictures.length > 0 && <div className="flex w-full flex-wrap gap-1.5 px-3 pb-2">
        {row.pictures.map((pic) => <button key={pic.path} type="button" aria-label={`View picture: ${pic.title}`} title={`View picture: ${pic.title}`}
          className="cursor-pointer rounded border border-border/40 overflow-hidden hover:opacity-80 focus-visible:outline-2 focus-visible:outline-ring"
          onClick={(event) => actions.openInReader({ path: pic.path, title: pic.title || pic.path }, event.currentTarget)}>
          <img src={pictureSrc(actions, pic.path)} alt="" loading="lazy" className="h-6 w-9 object-cover bg-muted/20"
            onError={(event) => { event.currentTarget.style.display = 'none'; }} />
        </button>)}
      </div>}
      <AskCompact card={commit ? { kind: 'commit', sha: commit.sha.slice(0, 7), subject: target.title, repo: commit.repo }
        : { kind: 'file', id: boardCardId(id), title: target.title, path: target.path }}
        label={commit ? `commit ${commit.sha.slice(0, 7)}` : row.name} className="right-1.5 top-1.5" />
    </article>
  </div>;
}

function contributorSource(
  record: EvidenceRecord, summary: ReaderTarget, rows: readonly MadeRow[], files: readonly WorkspaceFileEntry[],
): ReaderTarget {
  const path = normalizeWorkspaceFilePath(summary.path);
  const directory = path.slice(0, path.lastIndexOf('/') + 1);
  const availableReview = record.reviewRound && rows.find((row) => row.kind === 'Reviews' && `${row.id}/` === directory)
    ?.targets.find(({ target }) => normalizeWorkspaceFilePath(target.path) === `${directory}review${record.reviewRound}.md`)?.target;

  for (const link of record.links ?? []) {
    const local = classifyMarkdownLink(link, { documentPath: path });
    if (local.kind !== 'workspace-file' || !/\.md$/i.test(local.path)) continue;
    const linked = rows.flatMap((row) => row.targets)
      .find(({ target }) => normalizeWorkspaceFilePath(target.path) === local.path)?.target;
    if (linked) return linked;
    const file = files.find((item) => normalizeWorkspaceFilePath(item.path) === local.path);
    if (file) return {
      path: local.path, title: local.path.split('/').at(-1)!, stepKey: summary.stepKey,
      card: summary.stepKey ? stepWorkspaceFileNodeId(summary.stepKey, local.path) : undefined,
    };
  }
  return availableReview || summary;
}

function StoryContributors({ stepId, rows, files }: { stepId: string; rows: MadeRow[]; files: readonly WorkspaceFileEntry[] }) {
  const actions = useContext(BoardActionsContext);
  const workspaceId = actions?.workspaceId;
  const queryClient = useQueryClient();
  const summaries = rows.filter((row) => row.kind === 'Evidence' && /\/README\.md$/i.test(row.id));
  const evidence = useQueries({
    queries: workspaceId ? summaries.map(({ id, modifiedAt }) => {
      const scope = ['board-story-evidence', workspaceId, stepId, id];
      return {
        queryKey: [...scope, modifiedAt],
        queryFn: async ({ signal }: { signal: AbortSignal }) => {
          const document = await apiFetch<DocumentPreviewData>(
            `/api/workspace/${encodeURIComponent(workspaceId)}/documents/preview?name=${encodeURIComponent(id)}`, { signal },
          );
          return document?.kind === 'markdown' && typeof document.content === 'string'
            ? readStoryEvidence(document.content) : [];
        },
        // useQueries does not pass previous data to placeholderData. Take the last successful
        // version from the cache for this exact step and document while the new version is pending.
        placeholderData: () => {
          let latest: EvidenceRecord[] | undefined;
          let latestAt = -1;
          for (const [key, records] of queryClient.getQueriesData<EvidenceRecord[]>({ queryKey: scope })) {
            if (!records) continue;
            const updatedAt = queryClient.getQueryState(key)?.dataUpdatedAt ?? 0;
            if (updatedAt >= latestAt) {
              latest = records;
              latestAt = updatedAt;
            }
          }
          return latest;
        },
        staleTime: Infinity, retry: false, retryOnMount: false,
        refetchOnWindowFocus: false, refetchOnReconnect: false,
      };
    }) : [],
  });
  const contributors = summaries.flatMap((row, index) => {
    const summary = row.targets[0]!.target;
    const query = evidence[index];
    return (query?.isSuccess ? query.data : []).map((record) => ({
      ...record, key: `${row.id}:${record.role}`, target: contributorSource(record, summary, rows, files),
    }));
  });
  if (!actions || !contributors.length) return null;
  for (const row of rows) {
    const target = row.targets[0]?.target;
    if (row.kind === 'Commit' && target?.commit) contributors.push({
      key: row.id, role: 'Commit', actor: row.author?.trim() || undefined, detail: target.commit.sha.slice(0, 7), target,
    });
  }
  return <section aria-label="Who did it" className="mt-5">
    <h3 className="story-h3">Who did it</h3>
    <ol className="flex flex-wrap items-stretch gap-1">
      {contributors.map(({ key, role, actor, detail, target }, index) => <li key={key} className="flex min-w-0 max-w-full items-center gap-1">
        {index > 0 && <span aria-hidden="true" className="h-px w-2 shrink-0 bg-border" />}
        <Button type="button" variant="outline" aria-label={[role, actor, detail].filter(Boolean).join(' · ')}
          className="h-full min-h-8 max-w-full flex-col items-start gap-0 whitespace-normal break-words px-2.5 py-1 text-left shadow-none"
          onClick={(event) => actions.openInReader(target, event.currentTarget)}>
          <span className="font-semibold">{role}</span>
          {actor && <span className="font-normal text-muted-foreground">{actor}</span>}
          {detail && <span className={cn('font-normal text-muted-foreground', role === 'Commit' && 'font-mono')}>{detail}</span>}
        </Button>
      </li>)}
    </ol>
  </section>;
}

export function StoryStepArtifacts({ entry, files, showEmpty }: { entry: StoryEntry; files: readonly WorkspaceFileEntry[]; showEmpty: boolean }) {
  const actions = useContext(BoardActionsContext);
  const workspaceId = actions?.workspaceId;
  const fineTuning = files.find((file) => normalizeWorkspaceFilePath(file.path) === FINE_TUNING);
  const listed = Boolean(entry.label && workspaceId && fineTuning);
  const preview = useQuery({
    queryKey: ['board-story-leftovers', workspaceId, fineTuning?.modifiedAt],
    queryFn: () => apiFetch<DocumentPreviewData>(`/api/workspace/${encodeURIComponent(workspaceId!)}/documents/preview?name=${encodeURIComponent(FINE_TUNING)}`),
    enabled: listed, staleTime: Infinity, gcTime: Infinity, retry: false, retryOnMount: false,
    refetchOnWindowFocus: false, refetchOnReconnect: false,
  });
  const rows = madeInStep(entry, files, listed && !preview.isError ? preview.data?.content : undefined);
  if (!rows.length) return showEmpty && !preview.isFetching ? <p className="mt-5 text-[13px] text-muted-foreground">Nothing is linked to this step yet.</p> : null;
  return <>
    <section aria-label="Made in this step" className="mt-5">
      <h3 className="story-h3">Made in this step <span>{rows.length}</span></h3>
      <div className="grid max-w-[880px] gap-1.5">{rows.map((row) => <MadeThing key={row.id} row={row} />)}</div>
    </section>
    <StoryContributors stepId={entry.id} rows={rows} files={files} />
  </>;
}
