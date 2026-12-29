import { type KeyboardEvent, type ReactNode } from 'react';
import { cn } from '../../lib/utils.js';

export interface PlotColumn {
  key: string | number;
  segments: { key: string; value: number; colour: string }[];
  /** Under the bar. */
  label?: ReactNode;
  /** On top of the bar. */
  value?: string;
}

/** Stacked bars with a round axis. The picked bar is read out by the chart around it; the arrow keys pick one too. */
export function Plot({ label, columns, top, format, picked, onPick, wide }: {
  label: string; columns: readonly PlotColumn[]; top: number; format: (value: number) => string;
  picked: number | null; onPick: (index: number | null) => void; wide?: boolean;
}) {
  function onKeyDown(event: KeyboardEvent) {
    const last = columns.length - 1;
    const next = event.key === 'ArrowRight' ? Math.min(last, (picked ?? -1) + 1) : event.key === 'ArrowLeft' ? Math.max(0, (picked ?? last + 1) - 1)
      : event.key === 'Home' ? 0 : event.key === 'End' ? last : event.key === 'Escape' ? null : undefined;
    if (next === undefined) return;
    event.preventDefault();
    onPick(next);
  }
  return (
    <div className={cn('flex gap-2', wide ? 'mt-7' : 'mt-3')}>
      <div aria-hidden="true" className="relative h-44 w-10 shrink-0 text-right text-xs tabular-nums text-muted-foreground">
        {[1, 0.5, 0].map((part) => (
          <span key={part} className="absolute right-0 -translate-y-1/2" style={{ top: `${(1 - part) * 100}%` }}>{format(top * part)}</span>
        ))}
      </div>
      <div className="min-w-0 flex-1">
        <div role="group" tabIndex={0} aria-label={`${label}. Use the arrow keys to read each bar.`}
          onKeyDown={onKeyDown} onPointerLeave={() => onPick(null)} onBlur={() => onPick(null)}
          className="relative flex h-44 rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring">
          {[0, 50, 100].map((at) => <div key={at} aria-hidden="true" className="absolute inset-x-0 border-t border-border/60" style={{ top: `${at}%` }} />)}
          {columns.map(({ key, segments, value }, index) => {
            const total = segments.reduce((sum, segment) => sum + segment.value, 0);
            return (
              <div key={key} data-token-bar="" onPointerEnter={() => onPick(index)} onPointerDown={() => onPick(index)}
                className={cn('relative flex min-w-0 flex-1 flex-col items-center justify-end', picked === index && 'bg-accent/60')}>
                {value !== undefined && <span aria-hidden="true" className="mb-1 text-xs font-medium tabular-nums">{value}</span>}
                <div className={cn('flex w-3/5 shrink-0 flex-col-reverse gap-0.5 overflow-hidden rounded-t-sm', wide ? 'max-w-14' : 'max-w-6')} style={{ height: `${(total / top) * 100}%` }}>
                  {segments.map((segment) => segment.value > 0 && <div key={segment.key} className={cn('min-h-0 basis-0', segment.colour)} style={{ flexGrow: segment.value }} />)}
                </div>
              </div>
            );
          })}
        </div>
        <div aria-hidden="true" className="mt-1 flex text-xs text-muted-foreground">
          {columns.map(({ key, label: name }) => <span key={key} className="relative h-4 min-w-0 flex-1 text-center">{name}</span>)}
        </div>
      </div>
    </div>
  );
}

/** The big number above a chart, and what it is made of. It follows the picked bar. */
export function Readout({ value, note, parts }: { value: string; note: string; parts: { key: string; name: string; value: string; colour: string }[] }) {
  return (
    <div role="status" data-token-readout="" className="min-h-12">
      <p className="text-xl font-semibold">{value}<span className="ml-2 text-xs font-normal text-muted-foreground">{note}</span></p>
      <ul className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-xs">
        {parts.map((part) => (
          <li key={part.key} className="flex items-center gap-1.5">
            <span aria-hidden="true" className={cn('size-2.5 rounded-sm', part.colour)} />
            <span className="font-medium tabular-nums">{part.value}</span>
            <span className="text-muted-foreground">{part.name}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function ChartTable({ head, rows }: { head: readonly string[]; rows: readonly (readonly string[])[] }) {
  return (
    <details className="mt-3 text-xs">
      <summary className="w-fit cursor-pointer rounded-sm text-muted-foreground hover:text-foreground">Show as a table</summary>
      <div className="mt-2 max-h-72 overflow-auto" tabIndex={0} role="region" aria-label="Tokens in a table">
        <table className="w-full tabular-nums">
          <thead><tr className="text-left text-muted-foreground">
            {head.map((name, index) => <th key={name} scope="col" className={cn('py-1 font-medium', index < head.length - 1 && 'pr-4', index > 0 && 'text-right')}>{name}</th>)}
          </tr></thead>
          <tbody>{rows.map(([name, ...cells]) => (
            <tr key={name} className="border-t border-border/60">
              <th scope="row" className="py-1 pr-4 text-left font-normal">{name}</th>
              {cells.map((cell, index) => <td key={head[index + 1]} className={cn('py-1 text-right', index < cells.length - 1 && 'pr-4')}>{cell}</td>)}
            </tr>
          ))}</tbody>
        </table>
      </div>
    </details>
  );
}
