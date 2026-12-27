/** The frame of what the person looks at under the roads, and the parts it is made of. */

import type { ReactNode } from 'react';
import { ChevronLeft, ChevronRight, X } from 'lucide-react';
import { IconButton } from '../../../design/index.js';
import { cn } from '../../../lib/utils.js';
import { fullTitle, shortTitle } from './roadWords.js';

const SHOWN = 6;

/** `walk` goes from one to the next. In a narrow pane it stands with Close beside the title, and the answers get a line of their own. */
export function Frame({ title, meta, walk, actions, onClose, error, children, label }: { title: ReactNode; meta?: ReactNode; walk?: ReactNode; actions?: ReactNode; onClose: () => void; error?: string; children: ReactNode; label: string }) {
  return (
    <section
      aria-label={label}
      data-testid="surprise-panel"
      className="@container max-h-[48%] shrink-0 overflow-y-auto border-t border-border bg-card px-4 py-3 @min-[54rem]/roads:px-6"
    >
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-4 @min-[44rem]:grid-cols-[minmax(0,1fr)_auto_auto]">
        <h3 className="text-base leading-snug font-semibold">{title}</h3>
        {meta && <div className="col-span-2 row-start-2 text-xs text-muted-foreground @min-[44rem]:col-span-1">{meta}</div>}
        {actions && <div className="col-span-2 row-start-3 mt-2 flex flex-wrap items-center gap-2 @min-[44rem]:col-span-1 @min-[44rem]:col-start-2 @min-[44rem]:row-span-2 @min-[44rem]:row-start-1 @min-[44rem]:mt-0">{actions}</div>}
        <div className="col-start-2 row-start-1 flex items-center gap-1 @min-[44rem]:col-start-3 @min-[44rem]:row-span-2">
          {walk}
          <IconButton label="Close" size="sm" icon={<X />} onClick={onClose} />
        </div>
      </div>
      {error && <p role="alert" className="mt-2 text-sm text-destructive-foreground">{error}</p>}
      {children}
    </section>
  );
}

/** When it was and which goal it is about. A goal with nothing left to open is only named. */
export function When({ text, goal, onOpen }: { text: string; goal: string; onOpen?: (from: HTMLElement) => void }) {
  return (
    <span className="flex min-h-6 items-center gap-1">
      <span className="shrink-0">{text}</span>
      {goal && (onOpen
        ? <button type="button" title={goal} onClick={(event) => onOpen(event.currentTarget)} className="min-h-6 min-w-0 truncate rounded-sm underline decoration-border-hover underline-offset-2 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">{shortTitle(goal)}</button>
        : <span className="min-w-0 truncate">{shortTitle(goal)}</span>)}
    </span>
  );
}

/** From one to the next, when there are more. */
export function Walk({ what, place, of, onWalk }: { what: string; place: number; of: number; onWalk: (by: 1 | -1) => void }) {
  if (of < 2) return null;
  return (
    <span className="flex items-center text-xs text-muted-foreground tabular-nums">
      <IconButton label={`Previous ${what}`} size="sm" icon={<ChevronLeft />} onClick={() => onWalk(-1)} />
      {place + 1} of {of}
      <IconButton label={`Next ${what}`} size="sm" icon={<ChevronRight />} onClick={() => onWalk(1)} />
    </span>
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
/** A step's few words. Pressed, it opens the step. */
export const StepLink = ({ title, onOpen, className }: { title: string; onOpen: (from: HTMLElement) => void; className?: string }) => (
  <button type="button" title={fullTitle(title)} onClick={(event) => onOpen(event.currentTarget)} className={cn('min-h-6 rounded-sm text-left outline-none hover:text-primary focus-visible:ring-2 focus-visible:ring-ring', className)}>{shortTitle(title)}</button>
);
/** With `onOpen` each step can be opened; what is gone from the plan cannot. */
export function Steps<Item extends { id: string; title: string }>({ items, gone, onOpen }: { items: readonly Item[]; gone?: boolean; onOpen?: (item: Item, from: HTMLElement) => void }) {
  return (
    <ul className="grid gap-1">
      {items.slice(0, SHOWN).map((item) => <li key={item.id} title={fullTitle(item.title)} className={cn('line-clamp-2', gone && 'text-muted-foreground line-through')}>{onOpen ? <StepLink title={item.title} onOpen={(from) => onOpen(item, from)} /> : shortTitle(item.title)}</li>)}
      {items.length > SHOWN && <li className="text-xs text-muted-foreground">and {items.length - SHOWN} more</li>}
    </ul>
  );
}
