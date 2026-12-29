import { useEffect, useRef, type KeyboardEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, ArrowRight, ChartColumn, ChartLine, Check, CodeXml, Ellipsis, Hash, MessageSquare, Pencil, RefreshCw, Scaling, ShieldCheck, Table2, Trash2 } from 'lucide-react';
import type { DashboardRange, DayReading, Vendor, WidgetDrawing, WidgetResult, WidgetSize, WidgetView } from '../../../../src/shared/dashboard.js';
import { Button, IconButton, Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger, Pill } from '../../design/index.js';
import { usePageVisible } from '../../lib/usePageVisible.js';
import { cn } from '../../lib/utils.js';
import { boardApi, inPeriod, timeOf, withPast } from './boardData.js';
import { CodeChart } from './CodeChart.js';
import { Finding, Ranking, SmartChart, useBox } from './SmartChart.js';
import { readable } from './widget.js';
import { WidgetChart } from './WidgetChart.js';

const SPAN: Record<WidgetSize, string> = { S: 'row-span-2', M: 'col-span-2 row-span-2', L: 'col-span-full row-span-3' };
const KIND_ICON = { number: Hash, line: ChartLine, bars: ChartColumn, table: Table2, code: CodeXml } as const;

export type WidgetAction = 'ask' | 'size' | 'earlier' | 'later' | 'review' | 'edit' | 'code' | 'remove' | { draw: WidgetDrawing['kind'] };

interface Props {
  board: string;
  view: WidgetView;
  size: WidgetSize;
  range: DashboardRange;
  readings?: DayReading[];
  vendor?: Vendor;
  picked: boolean;
  /** The person is arranging: the widget can be dragged, and moved with the arrow keys. */
  moving: boolean;
  onAction: (action: WidgetAction) => void;
  onDropped: (from: string) => void;
  /** Tells the page what the widget shows now, so that a question can take it along. */
  onData: (id: string, result: WidgetResult | undefined) => void;
}

export function BoardWidget({ board, view, size, range, readings, vendor, picked, moving, onAction, onDropped, onData }: Props) {
  const { widget, allowed, digest, connection } = view;
  const { id, title } = widget;
  const KindIcon = KIND_ICON[widget.draw.kind];
  const visible = usePageVisible();
  const refresh = useRef(false);
  const data = useQuery<WidgetResult>({
    queryKey: ['board-widget', board, id, digest, connection, range, widget.shape, widget.draw],
    enabled: allowed && visible, retry: false, placeholderData: (before) => before, refetchInterval: widget.everyMinutes * 60_000,
    queryFn: ({ signal }) => {
      const fresh = refresh.current;
      refresh.current = false;
      return boardApi.data(board, id, range, fresh, signal);
    },
  });
  const result = data.data, wrong = data.error?.message ?? result?.problem?.message;
  useEffect(() => onData(id, result), [id, result, onData]);
  useEffect(() => () => onData(id, undefined), [id, onData]);

  const keys = (event: KeyboardEvent) => {
    if (!moving || event.target !== event.currentTarget) return;
    const action = event.key === 'ArrowLeft' ? 'earlier' : event.key === 'ArrowRight' ? 'later' : null;
    if (action) { event.preventDefault(); onAction(action); }
  };
  const canSwitch = Boolean(widget.draw.value || widget.draw.formula);
  const kinds = [['number', 'Number', Hash], ['line', 'Line', ChartLine], ['bars', 'Bars', ChartColumn], ['table', 'Table', Table2]] as const;
  return (
    <article
      aria-label={title} data-widget={id} tabIndex={moving ? 0 : undefined} draggable={moving} onKeyDown={keys}
      onDragStart={(event) => event.dataTransfer.setData('text/plain', id)}
      onDragOver={(event) => { if (moving) event.preventDefault(); }}
      onDrop={(event) => { event.preventDefault(); onDropped(event.dataTransfer.getData('text/plain')); }}
      style={{ viewTransitionName: 'w-' + id }}
      className={cn(
        'group relative flex min-w-0 flex-col overflow-hidden rounded-card border border-border bg-card px-4 pt-3.5 pb-3 transition-[border-color,box-shadow] duration-150 focus-within:z-10 hover:z-10 [@media(hover:hover)]:hover:border-border-hover [@media(hover:hover)]:hover:shadow-card-hover',
        SPAN[size],
        picked && 'z-10 border-primary bg-row-hover-now-soft ring-1 ring-primary/40',
        moving && 'cursor-grab border-dashed border-primary/60 focus-visible:outline-2 focus-visible:outline-ring [&_input]:pointer-events-none',
      )}
    >
      <div className="mb-1.5 flex min-w-0 items-center gap-1.5 pr-1">
        <KindIcon aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
        <h2 className="min-w-0 flex-1 truncate text-[13px]/5 font-semibold text-foreground" title={[title, widget.about].filter(Boolean).join('\n')}>{title}</h2>
        {vendor?.name && (
          <span className={cn('shrink-0 truncate text-xs text-muted-foreground transition-opacity duration-100 group-focus-within:opacity-0 group-hover:opacity-0 max-sm:hidden', picked && 'opacity-0')}>
            {vendor.name}
          </span>
        )}
      </div>
      <div className="flex min-h-0 flex-1 flex-col">
        {!allowed ? (
          <div className="m-auto flex max-w-xs flex-col items-center gap-2 text-center">
            <div className="flex items-center gap-2">
              <SchematicPlaceholder kind={widget.draw.kind} />
              <Pill tone="neutral">Paused</Pill>
            </div>
            {widget.about && <p className="line-clamp-2 text-xs text-muted-foreground">{widget.about}</p>}
            <p className="text-xs text-muted-foreground">{connection || !vendor ? 'Look at what this widget reads first.' : `Connect ${vendor.name} to see this.`}</p>
            <Button size="sm" variant="outline" onClick={() => onAction('review')}><ShieldCheck /> Review</Button>
          </div>
        ) : result?.rows ? <Body {...{ id, title, size, readings, range, result }} draw={widget.draw} />
          : wrong ? null : <p role="status" className="m-auto text-xs text-muted-foreground">Reading…</p>}
        {allowed && wrong && (
          <p role="alert" className={cn('text-xs text-warning-foreground', result?.rows ? 'truncate' : 'm-auto line-clamp-4 text-center')} title={wrong}>
            {result?.rows && result.at ? `From ${readable(result.at)}. ` : ''}{wrong}
          </p>
        )}
      </div>
      <div className={cn('absolute top-2 right-2 flex rounded-md bg-card transition-opacity duration-100 [@media(hover:hover)]:opacity-0 group-focus-within:opacity-100 group-hover:opacity-100', picked && 'opacity-100!')}>
        <IconButton label={'Ask about ' + title} icon={<MessageSquare />} aria-pressed={picked} className="aria-pressed:bg-primary/10 aria-pressed:text-primary max-sm:hidden" onClick={() => onAction('ask')} />
        <IconButton label={'Change size of ' + title} icon={<Scaling />} className="max-sm:hidden" onClick={() => onAction('size')} />
        <Menu>
          <MenuTrigger render={<IconButton label={'More for ' + title} icon={<Ellipsis />} />} />
          <MenuPopup align="end" className="min-w-52">
            {canSwitch && kinds.map(([kind, label, Icon]) => (
              <MenuItem key={kind} onClick={() => onAction({ draw: kind })}>
                <Icon /> {label} {widget.draw.kind === kind && <Check aria-label="In use" className="ml-auto" />}
              </MenuItem>
            ))}
            <MenuItem onClick={() => onAction('code')}><CodeXml /> Your own code</MenuItem>
            <MenuSeparator />
            <MenuItem onClick={() => onAction('ask')}><MessageSquare /> Ask about this</MenuItem>
            <MenuItem onClick={() => onAction('size')}><Scaling /> Change size</MenuItem>
            <MenuItem onClick={() => onAction('earlier')}><ArrowLeft /> Move earlier</MenuItem>
            <MenuItem onClick={() => onAction('later')}><ArrowRight /> Move later</MenuItem>
            <MenuSeparator />
            {allowed && <MenuItem onClick={() => { refresh.current = true; void data.refetch(); }}><RefreshCw /> Read again</MenuItem>}
            <MenuItem onClick={() => onAction('review')}><ShieldCheck /> What it reads</MenuItem>
            <MenuItem onClick={() => onAction('edit')}><Pencil /> Edit</MenuItem>
            <MenuItem onClick={() => onAction('remove')}><Trash2 /> Remove</MenuItem>
            {result?.at && <p className="px-2 pt-1 pb-1.5 text-xs text-muted-foreground">{vendor?.name} · Read {readable(result.at)}</p>}
          </MenuPopup>
        </Menu>
      </div>
    </article>
  );
}

function SchematicPlaceholder({ kind }: { kind: WidgetDrawing['kind'] }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 80 32" className="h-7 w-16 shrink-0 text-border">
      {kind === 'bars' || kind === 'code' ? (
        <>
          <rect x="6" y="18" width="10" height="12" rx="2" className="fill-muted stroke-border" />
          <rect x="22" y="10" width="10" height="20" rx="2" className="fill-muted stroke-border" />
          <rect x="38" y="14" width="10" height="16" rx="2" className="fill-muted stroke-border" />
          <rect x="54" y="6" width="10" height="24" rx="2" className="fill-muted stroke-border" />
        </>
      ) : kind === 'table' ? (
        <>
          <rect x="6" y="5" width="68" height="6" rx="2" className="fill-muted" />
          <rect x="6" y="14" width="44" height="4" rx="1" className="fill-muted" />
          <rect x="56" y="14" width="18" height="4" rx="1" className="fill-muted" />
          <rect x="6" y="22" width="38" height="4" rx="1" className="fill-muted" />
          <rect x="56" y="22" width="18" height="4" rx="1" className="fill-muted" />
        </>
      ) : kind === 'number' ? (
        <>
          <rect x="6" y="6" width="36" height="12" rx="3" className="fill-muted" />
          <polyline points="6,26 24,22 44,24 62,18 74,20" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" />
        </>
      ) : (
        <polyline points="4,24 18,18 32,21 48,11 62,14 76,7" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
      )}
    </svg>
  );
}

function Body({ id, title, size, draw, result, readings, range }: Pick<Props, 'size' | 'readings' | 'range'> & { id: string; title: string; draw: WidgetDrawing; result: WidgetResult }) {
  const rows = result.rows!;
  if (!rows.length) return <p className="m-auto text-xs text-muted-foreground">The source has no rows for this.</p>;
  if (draw.kind === 'code') return <CodeBody {...{ title, draw }} rows={rows} />;
  if (draw.kind === 'table') return <div className="min-h-0 flex-1 overflow-auto [&>div]:max-h-none [&>div]:overflow-visible"><WidgetChart draw={draw} rows={rows} title={title} /></div>;
  const shown = withPast(draw, rows, readings, range);
  const ranking = draw.kind === 'bars' && !rows.every((row) => draw.label && timeOf(row[draw.label]) !== null);
  return ranking ? <Ranking draw={draw} rows={rows} /> : <SmartChart id={id} title={title} draw={shown.draw} rows={inPeriod(shown.draw, shown.rows, range)} all={shown.rows} size={size} />;
}

function CodeBody({ title, draw, rows }: { title: string; draw: WidgetDrawing; rows: NonNullable<WidgetResult['rows']> }) {
  const { ref, height } = useBox();
  return (
    <>
      <div ref={ref} className="min-h-0 flex-1 overflow-hidden">{height > 0 && <CodeChart code={draw.code ?? ''} rows={rows} title={title} height={height} />}</div>
      <Finding draw={draw} rows={rows} />
    </>
  );
}
