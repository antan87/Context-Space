import { useEffect, useRef, type KeyboardEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, ArrowRight, ChartColumn, ChartLine, Check, CodeXml, Ellipsis, Hash, MessageSquare, Pencil, RefreshCw, Scaling, ShieldCheck, Table2, Trash2 } from 'lucide-react';
import type { DashboardRange, DayReading, Vendor, WidgetDrawing, WidgetResult, WidgetSize, WidgetView } from '../../../../src/shared/dashboard.js';
import { Button, IconButton, Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from '../../design/index.js';
import { usePageVisible } from '../../lib/usePageVisible.js';
import { cn } from '../../lib/utils.js';
import { boardApi, inPeriod, timeOf, withPast } from './boardData.js';
import { CodeChart } from './CodeChart.js';
import { Finding, Ranking, SmartChart, useBox } from './SmartChart.js';
import { readable } from './widget.js';
import { WidgetChart } from './WidgetChart.js';

const SPAN: Record<WidgetSize, string> = { S: 'row-span-2', M: 'col-span-2 row-span-2', L: 'col-span-full row-span-3' };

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
      className={cn('group relative flex min-w-0 flex-col overflow-hidden bg-card px-4 pt-3 pb-2.5 outline outline-border focus-within:z-10 hover:z-10', SPAN[size],
        picked && 'z-10 outline-2 -outline-offset-1 outline-primary', moving && 'cursor-grab focus-visible:outline-2 focus-visible:outline-ring [&_input]:pointer-events-none')}
    >
      <h2 className="mb-0.5 truncate pr-6 text-[13px]/5 font-medium" title={[title, widget.about].filter(Boolean).join('\n')}>{title}</h2>
      <div className="flex min-h-0 flex-1 flex-col">
        {!allowed ? (
          <div className="m-auto space-y-1 text-center text-xs text-muted-foreground">
            <p>{connection || !vendor ? 'Look at what this widget reads first.' : `Connect ${vendor.name} to see this.`}</p>
            <Button size="sm" variant="ghost" onClick={() => onAction('review')}><ShieldCheck /> Review</Button>
          </div>
        ) : result?.rows ? <Body {...{ id, title, size, readings, range, result }} draw={widget.draw} />
          : wrong ? null : <p role="status" className="m-auto text-xs text-muted-foreground">Reading…</p>}
        {allowed && wrong && (
          <p role="alert" className={cn('text-xs text-warning-foreground', result?.rows ? 'truncate' : 'm-auto line-clamp-4 text-center')} title={wrong}>
            {result?.rows && result.at ? `From ${readable(result.at)}. ` : ''}{wrong}
          </p>
        )}
      </div>
      <div className={cn('absolute top-1.5 right-1.5 flex rounded-md bg-card transition-opacity duration-100 [@media(hover:hover)]:opacity-0 group-focus-within:opacity-100 group-hover:opacity-100', picked && 'opacity-100!')}>
        <IconButton label={'Ask about ' + title} icon={<MessageSquare />} aria-pressed={picked} className="aria-pressed:text-primary max-sm:hidden" onClick={() => onAction('ask')} />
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
