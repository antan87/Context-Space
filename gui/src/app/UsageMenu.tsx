import { useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Gauge, X } from 'lucide-react';
import type { AccountUsage } from '../../../src/agent/conversation-types.js';
import { Button, IconButton, Popover, PopoverClose, PopoverPopup, PopoverTitle, PopoverTrigger } from '../design/index.js';
import { usageHeadline } from '../features/chat/chatLimits.js';
import { LimitRow } from '../features/chat/MemoryLimitsPopover.js';
import { agoText } from '../features/plan/whatsNew.js';
import { dashboardSessionFetch } from '../features/terminal/client.js';
import { useClockTick } from '../lib/useClockTick.js';
import { cn } from '../lib/utils.js';
import { usageButton } from './usageButton.js';

const usageKey = ['account-usage'];
/** Opening the popup again this soon after a check shows those numbers instead of asking the agents once more. */
const FRESH_MS = 30_000;

async function request(path: string, method: 'GET' | 'POST', signal?: AbortSignal): Promise<AccountUsage[]> {
  const response = await dashboardSessionFetch(path, { method, signal });
  if (!response.ok) throw new Error('Could not check usage.');
  return response.json();
}

function Account({ account, now }: { account: AccountUsage; now: number }) {
  const { name, reported, limits, problem } = account;
  return (
    <section aria-label={`${name} usage`} className="space-y-2 border-t border-border pt-3">
      <h3 className="text-xs font-semibold">{name}</h3>
      {problem && <p className="text-xs text-muted-foreground">{problem}</p>}
      {limits?.windows.map((window, index) => (
        <LimitRow key={`${window.label}-${index}`} window={window} now={now} resetNote="Check again for new numbers." />
      ))}
      {!problem && !limits?.windows.length && (
        <p className="text-xs text-muted-foreground">
          {!reported ? `${name} doesn't report its usage limits.`
            : limits ? `${name} has no usage limits to show for this account.`
              : `${name} has not reported its usage yet.`}
        </p>
      )}
    </section>
  );
}

/** Usage without a chat, in the top bar. The agents are asked for their limits only when this is opened. */
export function UsageMenu() {
  const client = useQueryClient();
  const headingRef = useRef<HTMLDivElement>(null);
  const [checkedAt, setCheckedAt] = useState<number>();
  const tick = useClockTick();
  // Every minute, what is already known: the last check and the reports of open chats. This starts no agent.
  const usage = useQuery({ queryKey: usageKey, queryFn: ({ signal }) => request('/api/usage', 'GET', signal), refetchInterval: 60_000, retry: false });
  const check = useMutation({
    mutationFn: () => request('/api/usage/check', 'POST'),
    onSuccess: async (accounts) => {
      // A read still on its way is older than this answer and must not replace it.
      await client.cancelQueries({ queryKey: usageKey });
      client.setQueryData(usageKey, accounts);
      setCheckedAt(Date.now());
    },
  });
  const accounts = usage.data ?? [];
  const now = accounts.reduce((latest, account) => Math.max(latest, account.limits?.reportedAt ?? 0), Math.max(tick, checkedAt ?? 0));
  const button = usageButton(accounts, now);
  const headline = usageHeadline(accounts, now);

  return (
    <Popover onOpenChange={(open) => {
      if (open && !check.isPending && (checkedAt === undefined || Date.now() - checkedAt > FRESH_MS)) check.mutate();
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
          {!accounts.length && !check.isPending && !check.isError && (
            <p className="text-xs text-muted-foreground">No AI tools were found on this computer.</p>
          )}
          <div className="flex items-center justify-between gap-2 border-t border-border pt-2 text-xs text-muted-foreground">
            <p role="status">
              {check.isPending ? 'Checking your limits…'
                : check.isError ? 'Could not check usage.'
                  : checkedAt ? `Checked ${agoText(new Date(checkedAt).toISOString(), new Date(now))}` : ''}
            </p>
            <Button size="sm" variant="ghost" disabled={check.isPending} onClick={() => check.mutate()}>Check again</Button>
          </div>
        </div>
      </PopoverPopup>
    </Popover>
  );
}
