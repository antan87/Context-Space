import { Gauge, Shrink, X } from 'lucide-react';
import type { RoomParticipantSnapshot } from '../../../../src/agent/conversation-types.js';
import { HarnessIcon } from '../../components/icons/HarnessIcon.js';
import { IconButton, Popover, PopoverPopup, PopoverTrigger } from '../../design/index.js';
import { useClockTick } from '../../lib/useClockTick.js';
import { limitDetails, memoryShare, memoryTone, roomMemorySummary } from './chatLimits.js';

function barFillClass(tone: 'normal' | 'warning' | 'danger'): string {
  if (tone === 'danger') return 'bg-destructive';
  if (tone === 'warning') return 'bg-state-needs';
  return 'bg-primary';
}

export function MemoryLimitsPopover({
  participants,
  focusedParticipantId,
  reservedParticipantIds,
  disabled,
  onCompact,
  onRemove,
}: {
  participants: readonly RoomParticipantSnapshot[];
  focusedParticipantId: string | null;
  reservedParticipantIds?: ReadonlySet<string>;
  disabled: boolean;
  onCompact: (participantId: string, invocation: string) => void;
  onRemove: (participantId: string) => void;
}) {
  const now = useClockTick();
  const { label, highestWarning } = roomMemorySummary(participants, focusedParticipantId, now);
  const single = participants.length === 1 ? participants[0]! : null;
  const singleDetails = single ? [
    ...(single.memoryTokens !== null && single.memorySize
      ? [`${single.memoryTokens.toLocaleString()} of ${single.memorySize.toLocaleString()} tokens used`]
      : []),
    ...limitDetails(single.limits, single.limitsReported ?? false, single.alias, now),
  ] : [];

  return (
    <div className="min-w-0">
      {highestWarning && (
        <p
          role="status"
          data-limit-notice={highestWarning.reached ? 'reached' : 'near'}
          className={`mb-1 flex items-center gap-1.5 text-xs ${highestWarning.reached ? 'font-medium text-destructive' : 'text-state-needs'}`}
        >
          <Gauge className="size-3.5 shrink-0" aria-hidden="true" />
          <span className="truncate">{highestWarning.text}</span>
        </p>
      )}
      <Popover>
        <PopoverTrigger
          render={
            <button
              type="button"
              data-memory-share=""
              className="rounded-sm text-left text-xs text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
          }
        >
          {label}
          {singleDetails.length > 0 && (
            <span className="sr-only"> ({singleDetails.join('; ')})</span>
          )}
        </PopoverTrigger>
        <PopoverPopup side="top" align="start" className="w-80 max-w-[calc(100vw-32px)] space-y-3 p-3">
          <p className="text-xs font-semibold">Memory &amp; limits</p>
          {participants.length === 0 ? (
            <p className="text-xs text-muted-foreground">No active agents in this room.</p>
          ) : (
            <div className="space-y-3">
              {participants.map((participant) => {
                const share = memoryShare(participant.memoryTokens, participant.memorySize ?? null);
                const tone = memoryTone(share);
                const limits = limitDetails(participant.limits, participant.limitsReported ?? false, participant.alias, now);
                const compactCommand = participant.commands?.find((command) =>
                  command.kind === 'command' && command.invocation.replace(/^[/$]/, '').toLowerCase() === 'compact');

                return (
                  <section key={participant.id} className="space-y-1.5 border-t border-border pt-2 first:border-t-0 first:pt-0">
                    <div className="flex items-center justify-between gap-2">
                      <span className="flex min-w-0 items-center gap-1.5 text-xs font-medium">
                        <HarnessIcon harness={participant.agent} className="size-3.5 shrink-0" />
                        <span className="truncate">{participant.alias}</span>
                      </span>
                      <div className="flex shrink-0 items-center gap-0.5">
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

                    <div className="space-y-1">
                      <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                        <span>Memory</span>
                        <span className="tabular-nums">
                          {share !== null
                            ? `${share}%`
                            : participant.memoryTokens !== null
                              ? `${participant.memoryTokens.toLocaleString()} tokens`
                              : 'Unknown'}
                        </span>
                      </div>
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                        <div
                          className={`h-full rounded-full ${barFillClass(tone)}`}
                          style={{ width: `${share ?? 0}%` }}
                        />
                      </div>
                      {share !== null && participant.memoryTokens !== null && participant.memorySize && (
                        <p className="text-xs tabular-nums text-muted-foreground">
                          {participant.memoryTokens.toLocaleString()} of {participant.memorySize.toLocaleString()} tokens used
                        </p>
                      )}
                    </div>

                    <div className="space-y-0.5 text-xs text-muted-foreground">
                      {limits.length > 0
                        ? limits.map((line) => <p key={line}>{line}</p>)
                        : <p>Limits not reported</p>}
                    </div>
                  </section>
                );
              })}
            </div>
          )}
        </PopoverPopup>
      </Popover>
    </div>
  );
}
