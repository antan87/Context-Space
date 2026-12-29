import { useRef, useState } from 'react';
import { ChevronRight, Gauge, X } from 'lucide-react';
import { Link } from 'react-router-dom';
import type { AccountUsage } from '../../../src/agent/conversation-types.js';
import { Button, IconButton, Popover, PopoverClose, PopoverPopup, PopoverTitle, PopoverTrigger } from '../design/index.js';
import { limitsWithoutWindows, usageHeadline } from '../features/chat/chatLimits.js';
import { LimitRow } from '../features/chat/UsagePanel.js';
import { agoText } from '../features/plan/whatsNew.js';
import { useAccountUsage } from '../features/usage/accountUsage.js';
import { cn } from '../lib/utils.js';
import { usageButton } from './usageButton.js';

function Account({ account, now }: { account: AccountUsage; now: number }) {
  const { name, plan, reported, limits, problem } = account;
  return (
    <section aria-label={`${name} usage`} className="space-y-2 border-t border-border pt-3">
      <h3 className="text-xs font-semibold">{name}{plan && <span className="ml-2 font-normal text-muted-foreground">{plan}</span>}</h3>
      {problem && <p className="text-xs text-muted-foreground">{problem}</p>}
      {limits?.windows.map((window, index) => (
        <LimitRow key={`${window.label}-${index}`} window={window} now={now} resetNote="Check again for new numbers." />
      ))}
      {!problem && !limits?.windows.length && (
        <p className="text-xs text-muted-foreground">
          {!reported ? `${name} doesn't report its usage limits.`
            : limits ? limitsWithoutWindows(name, limits, now, 'Check again for new numbers.')
              : `${name} has not reported its usage yet.`}
        </p>
      )}
    </section>
  );
}

/** Usage without a chat, in the top bar. The agents are asked for their limits only when this is opened. */
export function UsageMenu({ onNavigate }: { onNavigate: () => void }) {
  const headingRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const { accounts, now, checkedAt, checking, failed, check, checkIfOld } = useAccountUsage();
  const button = usageButton(accounts, now);
  const headline = usageHeadline(accounts, now);

  return (
    <Popover open={open} onOpenChange={(next) => {
      setOpen(next);
      if (next) checkIfOld();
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
        <div className="space-y-3 py-3">
          {headline && (
            <div data-usage-headline="">
              <p className="text-xs text-muted-foreground">{headline.title}</p>
              <p className={cn('text-xl font-semibold tabular-nums', headline.reached && 'text-destructive')}>{headline.when}</p>
              <p className="text-xs text-muted-foreground">{headline.detail}</p>
            </div>
          )}
          {accounts.map((account) => <Account key={account.agent} account={account} now={now} />)}
          {!accounts.length && !checking && !failed && (
            <p className="text-xs text-muted-foreground">No AI tools were found on this computer.</p>
          )}
          <div className="flex items-center justify-between gap-2 border-t border-border pt-2 text-xs text-muted-foreground">
            <p role="status">
              {checking ? 'Checking your limits…'
                : failed ? 'Could not check usage.'
                  : checkedAt ? `Checked ${agoText(new Date(checkedAt).toISOString(), new Date(now))}` : ''}
            </p>
            <Button size="sm" variant="ghost" disabled={checking} onClick={check}>Check again</Button>
          </div>
          <Link to="/usage" className="flex min-h-8 items-center justify-between rounded-md px-1 text-sm hover:bg-accent" onClick={() => { setOpen(false); onNavigate(); }}>
            All accounts & usage <ChevronRight size={15} aria-hidden="true" className="text-muted-foreground" />
          </Link>
        </div>
      </PopoverPopup>
    </Popover>
  );
}
