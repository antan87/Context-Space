/**
 * A document of the work, with its role and whether it is approved.
 */

import { useContext, useId } from 'react';
import type { NodeProps } from '@xyflow/react';
import { ExternalLink, FileText, PanelRightOpen } from 'lucide-react';
import { classifyMarkdownLink } from '../../../components/markdownLinks.js';
import { cn } from '../../../lib/utils.js';
import { BoardActionsContext, BoardReadingContext, firstControl } from '../boardActions.js';
import type { DocumentNode } from '../boardLayout.js';
import { Badge, CARD_BRICK as BRICK, CARD_FOCUS, FreshDot } from '../../../design/index.js';
import { Anchors, brickPress, hasDragSelection, TITLE_BUTTON } from './cardParts.js';
import { OPENER } from './cardOpener.js';

const ROLE_LABEL = { requirements: 'Requirements', design: 'Design', evidence: 'Evidence', reference: 'Reference' } as const;
const STATUS_LABEL = { draft: 'Draft', approved: 'Approved', superseded: 'Superseded' } as const;
const STATUS_BADGE = { draft: 'warning', approved: 'success', superseded: 'secondary' } as const;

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
