/** The frame of what the person looks at under the roads, and the parts it is made of. */

import type { ReactNode } from 'react';
import { X } from 'lucide-react';
import { IconButton } from '../../../design/index.js';
import { cn } from '../../../lib/utils.js';
import { fullTitle, shortTitle } from './roadWords.js';

const SHOWN = 6;

export function Frame({ title, meta, actions, onClose, error, children, label }: { title: ReactNode; meta?: ReactNode; actions?: ReactNode; onClose: () => void; error?: string; children: ReactNode; label: string }) {
  return (
    <section
      aria-label={label}
      data-testid="surprise-panel"
      onKeyDown={(event) => { if (event.key === 'Escape' && !event.defaultPrevented) { event.preventDefault(); event.stopPropagation(); onClose(); } }}
      className="@container max-h-[48%] shrink-0 overflow-y-auto border-t border-border bg-card px-4 py-3 @min-[54rem]/roads:px-6"
    >
      <div className="flex flex-wrap items-start gap-x-4 gap-y-2">
        <div className="min-w-0 flex-1 basis-60">
          <h3 className="text-base leading-snug font-semibold">{title}</h3>
          {meta && <div className="text-xs text-muted-foreground">{meta}</div>}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {actions}
          <IconButton label="Close" size="sm" icon={<X />} onClick={onClose} />
        </div>
      </div>
      {error && <p role="alert" className="mt-2 text-sm text-destructive-foreground">{error}</p>}
      {children}
    </section>
  );
}

export const Column = ({ title, children, className }: { title: string; children: ReactNode; className?: string }) => (
  <div className={cn('min-w-0', className)}>
    <h4 className="mb-1 text-xs font-medium text-muted-foreground">{title}</h4>
    {children}
  </div>
);
export const Box = ({ children, quiet }: { children: ReactNode; quiet?: boolean }) => (
  <div className={cn('rounded-card border px-3 py-2 text-sm leading-5', quiet ? 'border-border bg-muted text-muted-foreground' : 'border-border-hover bg-card')}>{children}</div>
);
export function Steps({ items, gone }: { items: ReadonlyArray<{ id: string; title: string }>; gone?: boolean }) {
  return (
    <ul className="grid gap-1">
      {items.slice(0, SHOWN).map((item) => <li key={item.id} title={fullTitle(item.title)} className={cn('line-clamp-2', gone && 'text-muted-foreground line-through')}>{shortTitle(item.title)}</li>)}
      {items.length > SHOWN && <li className="text-xs text-muted-foreground">and {items.length - SHOWN} more</li>}
    </ul>
  );
}
