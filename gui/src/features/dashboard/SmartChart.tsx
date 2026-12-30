import { useContext, useEffect, useId, useState, useSyncExternalStore } from 'react';
import { chartValues, finding, sayNumber } from '../../../../src/shared/dashboard-reading.js';
import type { WidgetDrawing, WidgetRow, WidgetSize } from '../../../../src/shared/dashboard.js';
import { cn } from '../../lib/utils.js';
import { PointerContext, pointAt, shortLabel, timeOf } from './boardData.js';

const compact = new Intl.NumberFormat(undefined, { notation: 'compact', maximumSignificantDigits: 3 });
const GUTTER = 48, AXIS = 18, TOP = 6;

export function useBox() {
  // State and not a ref: an error can take the element's place, and the element can come back.
  const [element, ref] = useState<HTMLDivElement | null>(null);
  const [box, setBox] = useState({ width: 0, height: 0 });
  useEffect(() => {
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => setBox({ width: Math.floor(entry.contentRect.width), height: Math.floor(entry.contentRect.height) }));
    observer.observe(element);
    return () => observer.disconnect();
  }, [element]);
  return { ref, ...box };
}

export function Finding({ draw, rows, className }: { draw: WidgetDrawing; rows: WidgetRow[]; className?: string }) {
  const { text, unusual, bad } = finding(draw, rows);
  if (!text) return null;
  const tinted = unusual && !className?.includes('truncate');
  return (
    <p className={cn(
      'text-xs text-balance',
      unusual ? 'font-medium text-foreground' : 'text-muted-foreground',
      bad && 'text-warning-foreground',
      tinted && 'rounded-md px-2 py-1',
      tinted && (bad ? 'bg-warning/10' : 'bg-primary/10'),
      className,
    )}>
      {unusual && <span aria-hidden="true" className={cn('mr-1.5 inline-block size-1.5 rounded-full align-middle', bad ? 'bg-warning' : 'bg-primary')} />}
      {text}
    </p>
  );
}

/** A number, and how it got there. Pointing at a moment here shows the same moment in every other line on the page. */
export function SmartChart({ id, title, draw, rows, all, size }: {
  id: string; title: string; draw: WidgetDrawing; rows: WidgetRow[]; /** Also the rows before the chosen period. */ all: WidgetRow[]; size: WidgetSize;
}) {
  const pointer = useContext(PointerContext);
  const { values, error, reason } = chartValues(draw, rows);
  const list = values ?? [], last = list.length - 1;
  const labels = rows.map((row, i) => (draw.label && row[draw.label]) ?? i + 1);
  const times = labels.map(timeOf);
  const pointed = useSyncExternalStore(pointer.subscribe, () => {
    const at = pointer.get();
    if (!at) return -1;
    return at.widget === id ? at.index : at.time === null ? -1 : pointAt(times, at.time);
  });
  if (error || !values) return <p role="alert" className="text-sm text-destructive">{error}</p>;
  const index = pointed >= 0 && pointed <= last ? pointed : last, value = list[index];
  const { usual, soFar } = finding(draw, all);
  const small = size === 'S', unit = draw.unit ?? '';
  const reading = value === null || value === undefined ? 'No value' : sayNumber(value, unit);
  const point = (at: number | null) => pointer.set(at === null ? null : { widget: id, index: at, time: times[at] });
  return (
    <div className={cn('flex min-h-0 flex-1', small ? 'flex-col' : 'gap-5 max-sm:gap-3', size === 'L' && 'max-sm:flex-col')}>
      <div className={cn('shrink-0 tabular-nums', !small && 'flex w-36 flex-col max-sm:w-28')}>
        <strong className={cn('block truncate font-semibold tracking-tight', size === 'L' ? 'text-4xl/11' : 'text-[28px]/8')}>
          {value === null || value === undefined ? '—' : sayNumber(value)}
          {unit && <span className="ml-1 text-sm font-normal text-muted-foreground">{unit}</span>}
        </strong>
        {last > 0 && draw.label && <span className="block truncate text-xs text-muted-foreground">{shortLabel(labels[index])}{soFar && index === last && ', so far'}</span>}
        {!small && <Finding draw={draw} rows={all} className="mt-auto" />}
      </div>
      {last > 0 && <Plot {...{ title, draw, list, labels, index, small, reading, point }} usual={small || draw.kind === 'bars' ? undefined : usual} pointing={pointed >= 0} />}
      {small && <Finding draw={draw} rows={all} className="mt-auto shrink-0 truncate pt-1.5" />}
      {reason && <p className="sr-only">Some samples are missing. {reason}</p>}
    </div>
  );
}

function Plot({ title, draw, list, labels, index, small, reading, point, pointing, usual }: {
  title: string; draw: WidgetDrawing; list: (number | null)[]; labels: unknown[]; index: number; small: boolean; reading: string; point: (at: number | null) => void; pointing: boolean; usual?: [number, number];
}) {
  const rawGradId = useId();
  const gradId = 'grad-' + rawGradId.replace(/[^a-zA-Z0-9_-]/g, '');
  const { ref, width, height } = useBox();
  const bars = draw.kind === 'bars', count = list.length;
  const known = list.filter((value) => value !== null);
  const also = bars ? [0] : usual ?? [];
  const high = Math.max(...known, ...also), low = Math.min(...known, ...also);
  const left = small ? 4 : GUTTER, bottom = small ? 4 : AXIS + 4, room = Math.max(1, width - left - 4), step = room / count;
  const x = (i: number) => left + (bars ? step * (i + 0.5) : (i * room) / (count - 1));
  // Dividing first keeps opposite extremes finite.
  const span = high / 2 - low / 2;
  const y = (value: number) => (span === 0 ? height / 2 : TOP + ((high / 2 - value / 2) / span) * (height - bottom - TOP));
  const lines: string[][] = [];
  list.forEach((value, i) => {
    if (value === null) return;
    if (i === 0 || list[i - 1] === null) lines.push([]);
    lines.at(-1)!.push(`${x(i)},${y(value)}`);
  });
  const baseY = height - bottom;
  const at = list[index];
  const text = 'fill-muted-foreground text-xs tabular-nums';
  return (
    <div ref={ref} className="relative min-h-0 min-w-0 flex-1 text-primary">
      {width > 0 && height > 20 && known.length > 0 && (
        <svg aria-hidden="true" className="absolute inset-0" width={width} height={height}>
          {!bars && (
            <defs>
              <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="currentColor" stopOpacity={0.16} />
                <stop offset="100%" stopColor="currentColor" stopOpacity={0} />
              </linearGradient>
            </defs>
          )}
          {!small && (
            <>
              <line x1={left} x2={width - 4} y1={y(high)} y2={y(high)} className="stroke-border" strokeOpacity={0.65} strokeDasharray="2 3" />
              {low !== high && (
                <>
                  <line x1={left} x2={width - 4} y1={y(high / 2 + low / 2)} y2={y(high / 2 + low / 2)} className="stroke-border" strokeOpacity={0.5} strokeDasharray="2 3" />
                  <line x1={left} x2={width - 4} y1={y(low)} y2={y(low)} className="stroke-border" strokeOpacity={0.65} strokeDasharray="2 3" />
                </>
              )}
            </>
          )}
          {usual && <rect x={left} width={room} y={y(usual[1])} height={Math.max(1, y(usual[0]) - y(usual[1]))} className="fill-accent" fillOpacity={0.75} />}
          {!small && (
            <>
              <text x={left - 8} y={y(high) + 4} textAnchor="end" className={text}>{compact.format(high)}</text>
              {low !== high && <text x={left - 8} y={y(low) + 4} textAnchor="end" className={text}>{compact.format(low)}</text>}
              <text x={left} y={height - 4} className={text}>{shortLabel(labels[0])}</text>
              <text x={width - 4} y={height - 4} textAnchor="end" className={text}>{shortLabel(labels.at(-1))}</text>
              {usual && width > 300 && (
                <>
                  <rect x={left + room / 2 - 46} y={height - 13} width="12" height="8" rx="2" className="fill-accent stroke-border" />
                  <text x={left + room / 2 - 30} y={height - 4} className={text}>Usual range</text>
                </>
              )}
            </>
          )}
          {bars
            ? list.map((value, i) => value !== null && (
              <rect key={i} x={x(i) - Math.min(step - 2, 24) / 2} width={Math.max(1, Math.min(step - 2, 24))} y={Math.min(y(value), y(0))} height={Math.max(1, Math.abs(y(value) - y(0)))} rx="3" fill="currentColor" opacity={pointing && i !== index ? 0.38 : 1} />
            ))
            : lines.map((line, i) => {
              if (line.length === 1) return <circle key={i} cx={line[0].split(',')[0]} cy={line[0].split(',')[1]} r="2" fill="currentColor" />;
              const firstX = line[0].split(',')[0];
              const lastX = line.at(-1)!.split(',')[0];
              return (
                <g key={i}>
                  <polygon points={`${firstX},${baseY} ${line.join(' ')} ${lastX},${baseY}`} fill={`url(#${gradId})`} />
                  <polyline points={line.join(' ')} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                </g>
              );
            })}
          {pointing && <line x1={x(index)} x2={x(index)} y1="0" y2={height - bottom + 4} className="stroke-muted-foreground" strokeDasharray="2 3" />}
          {!bars && at !== null && at !== undefined && (
            <>
              <circle cx={x(index)} cy={y(at)} r="7" fill="currentColor" fillOpacity={0.16} />
              <circle cx={x(index)} cy={y(at)} r="3.5" fill="currentColor" className="stroke-card" strokeWidth="2" />
            </>
          )}
        </svg>
      )}
      <input
        type="range" min={0} max={count - 1} value={index} aria-label={'Read each point of ' + title} aria-valuetext={shortLabel(labels[index]) + ', ' + reading}
        className="absolute inset-0 size-full cursor-crosshair opacity-0"
        onChange={(event) => point(Number(event.target.value))}
        onFocus={(event) => { if (event.currentTarget.matches(':focus-visible')) point(index); }}
        onBlur={() => point(null)}
        onPointerMove={(event) => {
          if (event.pointerType !== 'mouse') return;
          const inside = event.clientX - event.currentTarget.getBoundingClientRect().left - left;
          point(Math.max(0, Math.min(count - 1, Math.round(bars ? inside / step - 0.5 : (inside / room) * (count - 1)))));
        }}
        onPointerLeave={() => point(null)}
      />
    </div>
  );
}

/** Names with numbers, as rows. As many as fit; the rest is counted. */
export function Ranking({ draw, rows }: { draw: WidgetDrawing; rows: WidgetRow[] }) {
  const { ref, height } = useBox();
  const { values, error } = chartValues(draw, rows);
  if (error || !values) return <p role="alert" className="text-sm text-destructive">{error}</p>;
  const most = Math.max(...values.map((value) => Math.abs(value ?? 0))) || 1;
  const fit = Math.max(1, Math.floor(height / 28));
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-1.5">
      <div ref={ref} className="min-h-0 flex-1 overflow-hidden">
        {rows.slice(0, fit).map((row, i) => (
          <div key={i} className="grid h-7 grid-cols-[minmax(5rem,30%)_1fr_auto] items-center gap-3 text-[13px]">
            <span className="truncate" title={String((draw.label && row[draw.label]) ?? i + 1)}>{String((draw.label && row[draw.label]) ?? i + 1)}</span>
            <span aria-hidden="true" className="h-2 w-full overflow-hidden rounded-sm bg-muted">
              <span className="block h-full rounded-sm bg-primary transition-[width] duration-150" style={{ width: `${(Math.abs(values[i] ?? 0) / most) * 100}%` }} />
            </span>
            <span className="min-w-10 text-right tabular-nums">{values[i] === null ? '—' : sayNumber(values[i]!, draw.unit)}</span>
          </div>
        ))}
      </div>
      <div className="flex justify-between gap-3">
        <Finding draw={draw} rows={rows} />
        {rows.length > fit && <p className="ml-auto shrink-0 text-xs text-muted-foreground">{rows.length - fit} more</p>}
      </div>
    </div>
  );
}
