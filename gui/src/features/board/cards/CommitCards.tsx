/**
 * A commit, the work not committed yet, and the place where commits will appear.
 */

import { useContext, useId, type MouseEvent } from 'react';
import type { NodeProps } from '@xyflow/react';
import { GitCommitHorizontal, GitCompare, StickyNote } from 'lucide-react';
import { cn } from '../../../lib/utils.js';
import { agoText } from '../../plan/whatsNew.js';
import { CommitNotesContext, noteCountText, notesOfCommit, requestNotesView } from '../commitNotes.js';
import { BoardActionsContext, BoardReadingContext, firstControl, parseCommitNodeId, pictureSrc } from '../boardActions.js';
import type { CommitNode, PlaceholderNode, UncommittedNode } from '../boardLayout.js';
import { openCodeWindow } from '../../workspace-shell/openRequests.js';
import { CARD_BRICK as BRICK, CARD_FOCUS, FreshDot } from '../../../design/index.js';
import { askCard } from '../../../lib/content/askText.js';
import { Anchors, AskCompact, brickPress, hasDragSelection } from './cardParts.js';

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
