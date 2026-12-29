import type { ConversationLimitWindow, RoomParticipantSnapshot } from '../../../../src/agent/conversation-types.js';
import { hasReset, limitAttention } from '../../../../src/agent/usage-limits.js';
import { AlwaysContinue, LimitBackup } from './LimitResume.js';
import { agoText } from '../plan/whatsNew.js';
import {
  formatIn,
  formatReset,
  usageAccounts,
  usageHeadline,
  windowTone,
  type HandoverOptions,
  type UsageAccount,
} from './chatLimits.js';

function barFillClass(tone: 'normal' | 'warning' | 'danger'): string {
  if (tone === 'danger') return 'bg-destructive';
  if (tone === 'warning') return 'bg-state-needs';
  return 'bg-primary';
}

export function Bar({ share, tone }: { share: number; tone: 'normal' | 'warning' | 'danger' }) {
  return (
    <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
      <div className={`h-full rounded-full ${barFillClass(tone)}`} style={{ width: `${share}%` }} />
    </div>
  );
}

export function LimitRow({ window, now, resetNote = 'New numbers come with the next reply.' }: {
  window: ConversationLimitWindow; now: number; resetNote?: string;
}) {
  if (hasReset(window, now)) {
    return (
      <div className="text-xs">
        <p className="font-medium">{window.label}</p>
        <p className="text-muted-foreground">Has reset. {resetNote}</p>
      </div>
    );
  }
  const tone = windowTone(window);
  return (
    <div className="space-y-1 text-xs">
      <div className="flex items-center justify-between gap-2">
        <span className="font-medium">{window.label}</span>
        {window.usedPercent !== null && (
          <span className={`tabular-nums ${tone === 'danger' ? 'text-destructive' : tone === 'warning' ? 'text-state-needs' : ''}`}>{window.usedPercent}% used</span>
        )}
      </div>
      {window.usedPercent !== null && <Bar share={window.usedPercent} tone={tone} />}
      {window.resetsAt !== null && (
        <div className="flex items-center justify-between gap-2 tabular-nums text-muted-foreground">
          <span>Resets in {formatIn(window.resetsAt, now)}</span>
          <span>{formatReset(window.resetsAt, now)}</span>
        </div>
      )}
    </div>
  );
}

function AccountUsage({ account, now }: { account: UsageAccount; now: number }) {
  const { name, reported, limits } = account;
  if (!limits?.windows.length) {
    const attention = limitAttention(limits, now);
    return (
      <p className="text-xs text-muted-foreground">
        {attention?.reached ? `${name} reached its usage limit.${attention.resetsAt === null ? ' It did not say when it resets.' : ` It resets ${formatReset(attention.resetsAt, now)}.`}`
          : attention ? `${name} is close to its usage limit.${attention.resetsAt === null ? '' : ` It resets ${formatReset(attention.resetsAt, now)}.`}`
            : limits && limits.status !== 'ok' ? `${name}'s usage limit has reset. New numbers come with the next reply.`
              : limits ? `${name} has no usage limits to show for this account.`
              : reported ? `${name} has not reported its usage yet. It comes with a reply.`
                : `${name} doesn't report its usage limits.`}
      </p>
    );
  }
  return (
    <section aria-label={`${name} usage`} className="space-y-3">
      <p className="text-xs font-semibold">{name} usage</p>
      {limits.windows.map((window, index) => <LimitRow key={`${window.label}-${index}`} window={window} now={now} />)}
      {limits.reportedAt !== undefined && (
        <p className="text-xs text-muted-foreground">Updated {agoText(new Date(limits.reportedAt).toISOString(), new Date(now))}</p>
      )}
    </section>
  );
}

/** Every account's limits in this chat, and what happens when one stops an agent. */
export function UsagePanel({ participants, now, disabled, handover, onBackup, onAlwaysContinue }: {
  participants: readonly RoomParticipantSnapshot[];
  now: number;
  disabled: boolean;
  handover: HandoverOptions;
  onBackup: (id: string | null) => void;
  /** "Always continue" was just turned on: a limit reached now counts too. */
  onAlwaysContinue: () => void;
}) {
  const accounts = usageAccounts(participants);
  const headline = usageHeadline(accounts, now);
  return (
    <div className="space-y-3">
      {headline && (
        <div data-usage-headline="">
          <p className="text-xs text-muted-foreground">{headline.title}</p>
          <p className={`text-xl font-semibold tabular-nums ${headline.reached ? 'text-destructive' : ''}`}>{headline.when}</p>
          <p className="text-xs text-muted-foreground">{headline.detail}</p>
        </div>
      )}
      <LimitBackup handover={handover} onBackup={onBackup} disabled={disabled} />
      {accounts.some((account) => account.reported) && <AlwaysContinue onTurnedOn={onAlwaysContinue} />}
      {accounts.map((account) => <AccountUsage key={account.agent} account={account} now={now} />)}
    </div>
  );
}
