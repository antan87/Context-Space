import { ChevronRight } from 'lucide-react';
import { Link } from 'react-router-dom';
import type { AccountUsage } from '../../../src/agent/conversation-types.js';
import { Button } from '../design/index.js';
import { limitsWithoutWindows, usageHeadline } from '../features/chat/chatLimits.js';
import { LimitRow } from '../features/chat/UsagePanel.js';
import { agoText } from '../features/plan/whatsNew.js';
import type { useAccountUsage } from '../features/usage/accountUsage.js';
import { cn } from '../lib/utils.js';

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

/** What the Usage popup holds: each account's limits, and the way to the whole page. */
export function UsageMenuContents({ usage: { accounts, now, checkedAt, checking, failed, check }, onLeave }: {
  usage: ReturnType<typeof useAccountUsage>; onLeave: () => void;
}) {
  const headline = usageHeadline(accounts, now);
  return (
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
      <Link to="/usage" className="flex min-h-8 items-center justify-between rounded-md px-1 text-sm hover:bg-accent" onClick={onLeave}>
        All accounts & usage <ChevronRight size={15} aria-hidden="true" className="text-muted-foreground" />
      </Link>
    </div>
  );
}
