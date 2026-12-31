import { useId, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ChevronRight, CircleAlert, Ellipsis, Gauge, PanelsTopLeft, X } from 'lucide-react';
import { LoadFailed } from '../components/LoadFailed.js';
import { Button, IconButton, Popover, PopoverClose, PopoverPopup, PopoverTitle, PopoverTrigger } from '../design/index.js';
import { useAccountUsage } from '../features/usage/accountUsage.js';
import { loadWhenShown } from '../lib/loadWhenShown.js';
import { cn } from '../lib/utils.js';
import { usageButton } from './usageButton.js';

/** Most people open the app without opening this, so its contents are not among what the window loads at its start. */
const UsageMenuContents = loadWhenShown(() => import('./UsageMenuContents.js').then((m) => m.UsageMenuContents), {
  loading: <p role="status" className="py-3 text-xs text-muted-foreground">Loading…</p>,
  failed: <LoadFailed />,
});

export function HeaderMoreMenu({ dashboardsCurrent, onNavigate }: {
  dashboardsCurrent: boolean;
  onNavigate: () => void;
}) {
  const headingRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [usageOpen, setUsageOpen] = useState(false);
  const usageId = useId();
  const usage = useAccountUsage();
  const summary = usageButton(usage.accounts, usage.now);
  const attention = summary.tone !== 'normal';
  const attentionColor = summary.tone === 'reached' ? 'text-destructive' : 'text-warning-foreground';

  function navigate() {
    setOpen(false);
    setUsageOpen(false);
    onNavigate();
  }

  return (
    <Popover open={open} onOpenChange={(next) => {
      setOpen(next);
      if (!next) setUsageOpen(false);
    }}>
      <PopoverTrigger render={<IconButton size="sm"
        label={attention ? `More options · ${summary.text}` : 'More options'}
        icon={<span className="relative">
          <Ellipsis />
          {attention && <CircleAlert className={cn('absolute -top-1 -right-1.5 !size-3 rounded-full bg-card', attentionColor)} />}
        </span>}
        className="shrink-0 data-popup-open:bg-accent" />} />
      <PopoverPopup initialFocus={headingRef} align="end" className="w-80 max-w-[calc(100vw-1rem)]" viewportClassName="py-0">
        <div tabIndex={-1} ref={headingRef} className="flex items-center justify-between border-b py-2 outline-none">
          <PopoverTitle className="text-base">More options</PopoverTitle>
          <PopoverClose render={<IconButton label="Close more options" icon={<X />} />} />
        </div>
        <div className="space-y-1 py-2">
          <Button variant="ghost" size="sm" className="w-full justify-start"
            render={<Link to="/dashboards" aria-current={dashboardsCurrent ? 'page' : undefined} onClick={navigate} />}>
            <PanelsTopLeft /> Dashboards
          </Button>
          <Button variant="ghost" size="sm" className="w-full justify-start" aria-expanded={usageOpen} aria-controls={usageId}
            onClick={() => {
              if (!usageOpen) usage.checkIfOld();
              setUsageOpen(!usageOpen);
            }}>
            <Gauge /> Usage
            {attention && <span className={cn('ml-auto truncate text-xs tabular-nums', attentionColor)} title={summary.text}>{summary.text}</span>}
            <ChevronRight className={cn(!attention && 'ml-auto', usageOpen && 'rotate-90')} />
          </Button>
          <div id={usageId} hidden={!usageOpen}>
            {usageOpen && <UsageMenuContents usage={usage} onLeave={navigate} />}
          </div>
        </div>
      </PopoverPopup>
    </Popover>
  );
}
