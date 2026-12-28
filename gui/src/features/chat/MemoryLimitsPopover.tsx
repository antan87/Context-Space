import { Gauge, Shrink, X } from 'lucide-react';
import type { ConversationLimitWindow, RoomParticipantSnapshot } from '../../../../src/agent/conversation-types.js';
import { hasReset, limitAttention } from '../../../../src/agent/usage-limits.js';
import { AgentSign } from './AgentSign.js';
import { IconButton, Popover, PopoverPopup, PopoverTrigger } from '../../design/index.js';
import { AlwaysContinue, LimitBackup } from './LimitResume.js';
import { useClockTick } from '../../lib/useClockTick.js';
import { agoText } from '../plan/whatsNew.js';
import {
  formatIn,
  formatReset,
  limitAnnouncement,
  memoryLabel,
  memoryNotice,
  memoryShare,
  memoryTone,
  usageAccounts,
  usageAttention,
  usageDetails,
  usageHeadline,
  usageLine,
  usageNow,
  windowTone,
  type HandoverOptions,
  type UsageAccount,
} from './chatLimits.js';

function barFillClass(tone: 'normal' | 'warning' | 'danger'): string {
  if (tone === 'danger') return 'bg-destructive';
  if (tone === 'warning') return 'bg-state-needs';
  return 'bg-primary';
}

function Bar({ share, tone }: { share: number; tone: 'normal' | 'warning' | 'danger' }) {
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

export function MemoryLimitsPopover({
  participants,
  focusedParticipantId,
  reservedParticipantIds,
  disabled,
  planned = false,
  handover,
  onBackup,
  onAlwaysContinue,
  onCompact,
  onRemove,
}: {
  participants: readonly RoomParticipantSnapshot[];
  focusedParticipantId: string | null;
  reservedParticipantIds?: ReadonlySet<string>;
  disabled: boolean;
  /** What happens at the reset is decided, so the line does not warn about the limit any more. */
  planned?: boolean;
  handover: HandoverOptions;
  onBackup: (id: string | null) => void;
  /** "Always continue" was just turned on: a limit reached now counts too. */
  onAlwaysContinue: () => void;
  onCompact: (participantId: string, invocation: string) => void;
  onRemove: (participantId: string) => void;
}) {
  const now = usageNow(useClockTick(), participants);
  const accounts = usageAccounts(participants);
  const attention = usageAttention(accounts, now);
  const headline = usageHeadline(accounts, now);
  const notice = memoryNotice(participants);
  const single = participants.length === 1 ? participants[0]! : null;
  const details = single ? [
    ...(single.memoryTokens !== null && single.memorySize
      ? [`${single.memoryTokens.toLocaleString()} of ${single.memorySize.toLocaleString()} tokens used`]
      : []),
    ...usageDetails(accounts, now),
  ] : [];

  return (
    <div className="min-w-0">
      {notice && (
        <p
          role="status"
          data-memory-notice={notice.danger ? 'danger' : 'warning'}
          className={`mb-1 flex items-center gap-1.5 text-xs ${notice.danger ? 'font-medium text-destructive' : 'text-state-needs'}`}
        >
          <Gauge className="size-3.5 shrink-0" aria-hidden="true" />
          <span className="truncate">{notice.text}</span>
        </p>
      )}
      <p role="status" className="sr-only">{limitAnnouncement(attention, now)}</p>
      <Popover>
        <PopoverTrigger
          render={
            <button
              type="button"
              data-memory-share=""
              className="rounded-sm text-left text-xs tabular-nums text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
          }
        >
          {memoryLabel(participants, focusedParticipantId)}{' · Usage'}
          {attention && !(planned && attention.reached) && (
            <>{' · '}
              <span
                data-limit-notice={attention.reached ? 'reached' : 'near'}
                className={`font-medium ${attention.reached ? 'text-destructive' : 'text-state-needs'}`}
              >
                {accounts.length > 1 ? `${attention.name}: ` : ''}{usageLine(attention, now)}
              </span>
            </>
          )}
          {handover.backup && <span> · Backup: {handover.backup.alias}</span>}
          {details.length > 0 && <span className="sr-only"> ({details.join('; ')})</span>}
        </PopoverTrigger>
        <PopoverPopup side="top" align="start" aria-label="Usage and memory" className="w-80 max-w-[calc(100vw-32px)]">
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
          <p className={`text-xs font-semibold ${accounts.length ? 'border-t border-border pt-3' : ''}`}>Memory in this chat</p>
          {participants.length === 0 ? (
            <p className="text-xs text-muted-foreground">No active agents in this room.</p>
          ) : (
            <div className="space-y-3">
              {participants.map((participant) => {
                const share = memoryShare(participant.memoryTokens, participant.memorySize ?? null);
                const tone = memoryTone(share);
                const compactCommand = participant.commands?.find((command) =>
                  command.kind === 'command' && command.invocation.replace(/^[/$]/, '').toLowerCase() === 'compact');

                return (
                  <section key={participant.id} className="space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="flex min-w-0 items-center gap-1.5 text-xs font-medium">
                        <AgentSign agent={participant.agent} />
                        <span className="truncate">{participant.alias}</span>
                      </span>
                      <div className="flex shrink-0 items-center gap-0.5">
                        <span className="mr-1 text-xs tabular-nums text-muted-foreground">
                          {share !== null
                            ? `${share}%`
                            : participant.memoryTokens !== null
                              ? `${participant.memoryTokens.toLocaleString()} tokens`
                              : 'Unknown'}
                        </span>
                        {compactCommand && (
                          <IconButton
                            type="button"
                            size="xs"
                            label={participants.length === 1
                              ? `Free up memory (${compactCommand.invocation})`
                              : `Free up memory for ${participant.alias} (${compactCommand.invocation})`}
                            icon={<Shrink className="size-3" aria-hidden="true" />}
                            disabled={disabled || participant.status !== 'ready' || Boolean(reservedParticipantIds?.has(participant.id))}
                            onClick={() => onCompact(participant.id, compactCommand.invocation)}
                          />
                        )}
                        <IconButton
                          type="button"
                          size="xs"
                          label={`Remove ${participant.alias} from chat`}
                          icon={<X className="size-3" aria-hidden="true" />}
                          disabled={disabled}
                          onClick={() => onRemove(participant.id)}
                        />
                      </div>
                    </div>
                    <Bar share={share ?? 0} tone={tone} />
                    {share !== null && participant.memoryTokens !== null && participant.memorySize && (
                      <p className="text-xs tabular-nums text-muted-foreground">
                        {participant.memoryTokens.toLocaleString()} of {participant.memorySize.toLocaleString()} tokens used
                      </p>
                    )}
                  </section>
                );
              })}
            </div>
          )}
          </div>
        </PopoverPopup>
      </Popover>
    </div>
  );
}
