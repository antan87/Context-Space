import type { ReactNode } from 'react';
import { cn } from '../../lib/utils.js';
import { isWaiting, toolStatus, type Tone, type ToolRow } from './tokenUsage.js';

export const panel = 'rounded-card border border-border bg-card p-4';
export const NOT_REPORTED = 'Not reported';

export function Muted({ children }: { children: ReactNode }) {
  return <span className="text-muted-foreground">{children}</span>;
}

/** The second, quieter line of a cell. */
export function Sub({ children }: { children: ReactNode }) {
  return <span className="block text-xs font-normal text-muted-foreground">{children}</span>;
}

const DOT: Record<Tone, string> = { good: 'bg-state-done', near: 'bg-state-needs', bad: 'bg-destructive', none: 'bg-muted-foreground' };

export function StatusWord({ row, now, checking }: { row: ToolRow; now: number; checking: boolean }) {
  const { word, tone } = toolStatus(row, now, checking);
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-xs font-normal text-muted-foreground">
      <span aria-hidden="true" className={cn('size-2 shrink-0 rounded-full', DOT[tone])} />
      <span className={cn(tone === 'bad' && 'font-medium text-destructive', tone === 'near' && 'font-medium text-state-needs')}>{word}</span>
    </span>
  );
}

export function Plan({ row, checking }: { row: ToolRow; checking: boolean }) {
  return row.account?.plan ?? <Muted>{isWaiting(row, checking) ? 'Checking…' : NOT_REPORTED}</Muted>;
}

export function Meter({ share, className, thin }: { share: number; className: string; thin?: boolean }) {
  return (
    <div aria-hidden="true" className={cn('overflow-hidden rounded-full bg-muted', thin ? 'h-1' : 'h-1.5')}>
      <div className={cn('h-full rounded-full', className)} style={{ width: `${Math.min(100, Math.max(0, share))}%` }} />
    </div>
  );
}

/** A few choices of which one is on, such as the views of a chart. */
export function Choice<T extends string>({ label, options, value, onChange }: {
  label: string; options: readonly (readonly [T, string])[]; value: T; onChange: (value: T) => void;
}) {
  return (
    <div role="group" aria-label={label} className="flex flex-wrap gap-0.5 rounded-md bg-accent p-0.5 text-xs">
      {options.map(([each, name]) => (
        <button key={each} type="button" aria-pressed={each === value} onClick={() => onChange(each)}
          className={cn('rounded-sm px-2 py-1 outline-none focus-visible:ring-2 focus-visible:ring-ring', each === value ? 'bg-card font-medium' : 'text-muted-foreground hover:text-foreground')}>
          {name}
        </button>
      ))}
    </div>
  );
}
