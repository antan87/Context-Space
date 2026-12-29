import { useRef, useState } from 'react';
import { Gauge, X } from 'lucide-react';
import { LoadFailed } from '../components/LoadFailed.js';
import { IconButton, Popover, PopoverClose, PopoverPopup, PopoverTitle, PopoverTrigger } from '../design/index.js';
import { useAccountUsage } from '../features/usage/accountUsage.js';
import { loadWhenShown } from '../lib/loadWhenShown.js';
import { cn } from '../lib/utils.js';
import { usageButton } from './usageButton.js';

/** Most people open the app without opening this, so its contents are not among what the window loads at its start. */
const UsageMenuContents = loadWhenShown(() => import('./UsageMenuContents.js').then((m) => m.UsageMenuContents), {
  loading: <p role="status" className="py-3 text-xs text-muted-foreground">Loading…</p>,
  failed: <LoadFailed />,
});

/** Usage without a chat, in the top bar. The agents are asked for their limits only when this is opened. */
export function UsageMenu({ onNavigate }: { onNavigate: () => void }) {
  const headingRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const usage = useAccountUsage();
  const button = usageButton(usage.accounts, usage.now);

  return (
    <Popover open={open} onOpenChange={(next) => {
      setOpen(next);
      if (next) usage.checkIfOld();
    }}>
      <PopoverTrigger
        data-usage-button={button.tone}
        className={cn('flex min-h-8 shrink-0 items-center gap-1.5 rounded-md px-2 text-xs font-medium tabular-nums hover:bg-accent data-popup-open:bg-accent max-sm:px-1',
          button.tone === 'near' && 'bg-warning/10 text-warning-foreground',
          button.tone === 'reached' && 'bg-destructive/10 text-destructive')}
      >
        <Gauge size={16} className="max-[440px]:hidden" />
        {/* A narrow window keeps the colour and drops the words, which the popup says in full. */}
        <span className={button.tone === 'normal' ? undefined : 'max-sm:sr-only'}>{button.text}</span>
        {button.tone !== 'normal' && <span aria-hidden="true" className="sm:hidden">Usage</span>}
      </PopoverTrigger>
      <PopoverPopup initialFocus={headingRef} align="end" aria-label="Usage" className="w-80 max-w-[calc(100vw-1rem)]" viewportClassName="py-0">
        <div tabIndex={-1} ref={headingRef} className="flex items-center justify-between border-b py-2 outline-none">
          <PopoverTitle className="text-base">Usage</PopoverTitle>
          <PopoverClose render={<IconButton label="Close usage" icon={<X />} />} />
        </div>
        <UsageMenuContents usage={usage} onLeave={() => { setOpen(false); onNavigate(); }} />
      </PopoverPopup>
    </Popover>
  );
}
