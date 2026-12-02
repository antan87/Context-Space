import { useContext, useRef } from 'react';
import { type NodeProps } from '@xyflow/react';
import { ChevronDown, ChevronUp } from 'lucide-react';

import { cn } from '../../../lib/utils.js';
import { rowSurface } from '../../../design/index.js';
import { BoardActionsContext } from '../boardActions.js';
import type { RowHeadData, RowHeadNode } from '../boardLayout.js';
import { Anchors, hasDragSelection } from '../cards/cardParts.js';

/** The tabs on the header line of the row of cards tied to no step: pictures and files, and notes. One tab stop; Left and Right move and select. */
function RowTabs({ rowId, tabs }: { rowId: string; tabs: NonNullable<RowHeadData['tabs']> }) {
  const actions = useContext(BoardActionsContext);
  const list = useRef<HTMLDivElement>(null);
  const kinds = [{ key: 'media' as const, name: 'Media', count: tabs.media }, { key: 'notes' as const, name: 'Notes', count: tabs.notes }];
  const choose = (key: 'media' | 'notes', focus: boolean) => {
    actions?.setRowTab?.(rowId, key);
    if (focus) list.current?.querySelector<HTMLElement>(`[data-tab="${key}"]`)?.focus({ preventScroll: true });
  };
  return <div ref={list} role="tablist" aria-label="Kinds of cards" className="nodrag nopan flex shrink-0 items-center gap-0.5">
    {kinds.map((kind) => {
      const selected = tabs.active === kind.key;
      return <button
        key={kind.key} type="button" role="tab" data-tab={kind.key} aria-selected={selected} tabIndex={selected ? 0 : -1} disabled={!actions}
        onClick={() => choose(kind.key, false)}
        onKeyDown={(e) => {
          if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
          e.preventDefault();
          e.stopPropagation();
          choose(kind.key === 'media' ? 'notes' : 'media', true);
        }}
        className={cn('nodrag nopan inline-flex h-7 min-w-7 items-center gap-1 whitespace-nowrap rounded-md px-2 text-[13.5px] font-medium leading-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
          selected ? 'bg-accent text-foreground' : 'text-muted-foreground hover:bg-accent/40 hover:text-foreground')}
      >{kind.name}<span className={selected ? 'text-muted-foreground' : ''}>{kind.count}</span></button>;
    })}
  </div>;
}

/**
 * The header of a row, which stands above its things as a line of its own: its name and what it holds, as a button that opens the row
 * where it stands and closes it when it is open already; its chevron shows when the keyboard or the pointer is on it.
 */
export function BoardRowHead({ data }: NodeProps<RowHeadNode>) {
  const actions = useContext(BoardActionsContext);
  const label = [data.title, data.summary || data.caption].filter(Boolean).join(', ');
  const Chevron = data.expanded ? ChevronUp : ChevronDown;
  const body = <span className="flex min-w-0 flex-1 items-baseline gap-2">
    <span className="nodrag select-text truncate text-[14px] font-semibold leading-5 text-foreground" title={data.title}>{data.title}</span>
    {(data.summary || data.caption) && (
      <span className="shrink-0 whitespace-nowrap text-[13px] leading-5 text-muted-foreground" title={data.caption}>{data.summary}</span>
    )}
  </span>;

  const toggle = (
    <button
      type="button" data-row-control={data.rowId} aria-expanded={data.expanded} aria-label={label} disabled={!actions}
      onClick={(e) => { if (!hasDragSelection(e.currentTarget, e)) actions?.toggleRow?.(data.rowId); }}
      className={cn('board-row-control nodrag nopan select-text relative flex h-full min-w-0 flex-1 items-center gap-1.5 overflow-hidden text-left',
        rowSurface({ now: false, hover: 'hover:bg-accent/30' }))}
    >
      {body}
      <Chevron aria-hidden="true" className="size-4 shrink-0 text-muted-foreground board-row-chevron" />
    </button>
  );
  if (data.tabs) {
    return <div className="relative flex h-full w-full items-center gap-1">
      <Anchors />
      {toggle}
      <RowTabs rowId={data.rowId} tabs={data.tabs} />
    </div>;
  }
  return <div className="relative h-full w-full">
    <Anchors />
    {toggle}
  </div>;
}

/** What a folded row says when it holds nothing: not worth a word of its own beside a preview. */
