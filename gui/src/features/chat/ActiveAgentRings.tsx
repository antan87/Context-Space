import { Pencil, RotateCw, Shrink, X } from 'lucide-react';
import { useState } from 'react';
import {
  FULL_ACCESS_MODES,
  type RoomAgentRole,
  type RoomParticipantSnapshot,
} from '../../../../src/agent/conversation-types.js';
import { HarnessIcon } from '../../components/icons/HarnessIcon.js';
import {
  IconButton,
  Popover,
  PopoverPopup,
  PopoverTrigger,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from '../../design/index.js';
import { memoryShare, memoryTone } from './chatLimits.js';
import { ModeOption } from './ModeOption.js';

const ROLE_OPTIONS: { value: RoomAgentRole; label: string }[] = [
  { value: 'ordinary', label: 'Ordinary' },
  { value: 'builder', label: 'Builder' },
  { value: 'reviewer', label: 'Reviewer' },
  { value: 'architect', label: 'Architect' },
];

const RING_RADIUS = 12;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

function ringToneClass(tone: 'normal' | 'warning' | 'danger'): string {
  if (tone === 'danger') return 'text-destructive';
  if (tone === 'warning') return 'text-state-needs';
  return 'text-muted-foreground';
}

export function ActiveAgentRings({
  participants,
  focusedParticipantId,
  writerParticipantId,
  reservedParticipantIds,
  disabled,
  onFocus,
  onAct,
  onCompact,
  onReconnect,
  onRemove,
}: {
  participants: readonly RoomParticipantSnapshot[];
  focusedParticipantId: string | null;
  writerParticipantId: string | null;
  reservedParticipantIds?: ReadonlySet<string>;
  disabled: boolean;
  onFocus: (participantId: string) => void;
  onAct: (body: Record<string, unknown>) => void;
  onCompact: (participantId: string, invocation: string) => void;
  onReconnect: (participant: RoomParticipantSnapshot) => void;
  onRemove: (participantId: string) => void;
}) {
  const [openId, setOpenId] = useState<string | null>(null);
  const writerAlias = participants.find((participant) => participant.id === writerParticipantId)?.alias;

  if (participants.length === 0) return null;

  return (
    <div className="flex shrink-0 items-center" role="group" aria-label="Active agents">
      <div className="flex items-center -space-x-1.5">
        {participants.map((participant) => {
          const focused = participant.id === focusedParticipantId;
          const share = memoryShare(participant.memoryTokens, participant.memorySize ?? null);
          const tone = memoryTone(share);
          const dashOffset = share === null
            ? RING_CIRCUMFERENCE
            : RING_CIRCUMFERENCE * (1 - share / 100);
          const isWriter = participant.id === writerParticipantId || participant.hasBaton;
          const isWorking = participant.status === 'working';
          const compactCommand = participant.commands?.find((command) =>
            command.kind === 'command' && command.invocation.replace(/^[/$]/, '').toLowerCase() === 'compact');

          return (
            <div
              key={participant.id}
              className={`group relative flex items-center ${focused ? 'z-20' : 'z-10 hover:z-20 focus-within:z-20'}`}
            >
              <Popover
                open={openId === participant.id}
                onOpenChange={(open) => {
                  setOpenId(open ? participant.id : null);
                  if (open && !focused && !disabled) onFocus(participant.id);
                }}
              >
                <PopoverTrigger
                  render={
                    <button
                      type="button"
                      data-agent-ring={participant.alias}
                      aria-label={`${participant.alias}${isWriter ? ' (Edit Baton)' : ''}${share !== null ? `, memory ${share}%` : ''}`}
                      aria-pressed={focused}
                      className={`relative flex size-8 items-center justify-center rounded-full bg-card transition-transform focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${focused ? 'ring-1 ring-primary' : 'hover:scale-105'}`}
                    />
                  }
                >
                  <svg
                    className={`pointer-events-none absolute inset-0 size-8 -rotate-90 ${ringToneClass(tone)}`}
                    viewBox="0 0 28 28"
                    aria-hidden="true"
                  >
                    <circle
                      cx="14"
                      cy="14"
                      r={RING_RADIUS}
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2.5"
                      className="opacity-25"
                    />
                    {share !== null && (
                      <circle
                        cx="14"
                        cy="14"
                        r={RING_RADIUS}
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2.5"
                        strokeLinecap="round"
                        strokeDasharray={RING_CIRCUMFERENCE}
                        strokeDashoffset={dashOffset}
                      />
                    )}
                  </svg>
                  <span className={isWorking ? 'inline-flex motion-safe:animate-bounce group-hover:animate-none group-focus-within:animate-none' : 'inline-flex'}>
                    <HarnessIcon harness={participant.agent} className="size-3.5 shrink-0" />
                  </span>
                  {isWriter && (
                    <span
                      title="Holds the Edit Baton"
                      className="absolute -right-0.5 -bottom-0.5 flex size-3.5 items-center justify-center rounded-full border border-border bg-card text-primary"
                    >
                      <Pencil className="size-2.5" aria-hidden="true" />
                    </span>
                  )}
                </PopoverTrigger>
                <PopoverPopup side="bottom" align="end" className="w-72 max-w-[calc(100vw-32px)] space-y-3 p-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="flex items-center gap-1.5 text-sm font-semibold">
                        <HarnessIcon harness={participant.agent} className="size-3.5 shrink-0" />
                        <span className="truncate">{participant.alias}</span>
                      </p>
                      <p className="text-xs text-muted-foreground">
                        {participant.agentName} · {participant.status}
                        {isWriter ? ' · Edit Baton' : ' · Read-only'}
                        {participant.batonEnforcement === 'asks-first' ? ' (asks first)' : ''}
                      </p>
                      {participant.subagentsReported === false && (
                        <p className="text-xs text-muted-foreground">Subagents: not reported</p>
                      )}
                    </div>
                  </div>

                  <div className="space-y-2">
                    {participant.model && (
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs text-muted-foreground">Model</span>
                        <Select
                          value={participant.model.current}
                          disabled={disabled || participant.status !== 'ready'}
                          onValueChange={(value) => {
                            if (value !== null) onAct({ action: 'model', participantId: participant.id, value });
                          }}
                        >
                          <SelectTrigger aria-label={`Model for ${participant.alias}`} variant="default" size="sm" className="h-7 max-w-44 text-xs">
                            <SelectValue>
                              {participant.model.options.find((item) => item.value === participant.model?.current)?.label ?? participant.model.current}
                            </SelectValue>
                          </SelectTrigger>
                          <SelectPopup>
                            {participant.model.options.map(({ value, label }) => (
                              <SelectItem key={value} value={value}>{label}</SelectItem>
                            ))}
                          </SelectPopup>
                        </Select>
                      </div>
                    )}

                    {participant.effort && (
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs text-muted-foreground">Effort</span>
                        <Select
                          value={participant.effort.current}
                          disabled={disabled || participant.status !== 'ready'}
                          onValueChange={(value) => {
                            if (value !== null) onAct({ action: 'effort', participantId: participant.id, value });
                          }}
                        >
                          <SelectTrigger aria-label={`Effort for ${participant.alias}`} variant="default" size="sm" className="h-7 max-w-44 text-xs">
                            <SelectValue>
                              {participant.effort.options.find((item) => item.value === participant.effort?.current)?.label ?? participant.effort.current}
                            </SelectValue>
                          </SelectTrigger>
                          <SelectPopup>
                            {participant.effort.options.map(({ value, label }) => (
                              <SelectItem key={value} value={value}>{label}</SelectItem>
                            ))}
                          </SelectPopup>
                        </Select>
                      </div>
                    )}

                    {participant.mode && (
                      <div className="space-y-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs text-muted-foreground">Mode</span>
                          <Select
                            value={participant.mode.current}
                            disabled={disabled || participant.status !== 'ready'}
                            onValueChange={(value) => {
                              if (value !== null) onAct({ action: 'mode', participantId: participant.id, value });
                            }}
                          >
                            <SelectTrigger
                              aria-label={`Mode for ${participant.alias}`}
                              variant="default"
                              size="sm"
                              className={`h-7 max-w-44 text-xs ${FULL_ACCESS_MODES.has(participant.mode.current) ? 'text-destructive' : ''}`}
                            >
                              <SelectValue>
                                {participant.mode.options.find((item) => item.value === participant.mode?.current)?.label ?? participant.mode.current}
                              </SelectValue>
                            </SelectTrigger>
                            <SelectPopup>
                              {participant.mode.options.map(({ value, label }) => (
                                <SelectItem key={value} value={value}>
                                  <ModeOption value={value} label={label} isWriter={isWriter} writerAlias={writerAlias} />
                                </SelectItem>
                              ))}
                            </SelectPopup>
                          </Select>
                        </div>
                        {!isWriter && (
                          <p className="text-xs text-muted-foreground">An editing mode passes the Edit Baton to {participant.alias}.</p>
                        )}
                      </div>
                    )}

                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs text-muted-foreground">Role</span>
                      <Select
                        value={participant.role}
                        disabled={disabled}
                        onValueChange={(value) => {
                          if (value !== null) onAct({ action: 'role', participantId: participant.id, role: value });
                        }}
                      >
                        <SelectTrigger aria-label={`Role for ${participant.alias}`} variant="default" size="sm" className="h-7 max-w-44 text-xs">
                          <SelectValue>
                            {ROLE_OPTIONS.find((item) => item.value === participant.role)?.label ?? 'Ordinary'}
                          </SelectValue>
                        </SelectTrigger>
                        <SelectPopup>
                          {ROLE_OPTIONS.map(({ value, label }) => (
                            <SelectItem key={value} value={value}>{label}</SelectItem>
                          ))}
                        </SelectPopup>
                      </Select>
                    </div>
                  </div>

                  <div className="flex items-center justify-end gap-1 border-t border-border pt-2">
                    <IconButton
                      type="button"
                      size="sm"
                      variant={isWriter ? 'outline' : 'ghost'}
                      label={isWriter ? 'Release Edit Baton' : `Pass Edit Baton to ${participant.alias}`}
                      icon={<Pencil className="size-3.5" aria-hidden="true" />}
                      disabled={disabled || participant.status !== 'ready'}
                      onClick={() => {
                        onAct({ action: 'baton', participantId: isWriter ? null : participant.id });
                        setOpenId(null);
                      }}
                    />
                    {compactCommand && (
                      <IconButton
                        type="button"
                        size="sm"
                        label={`Free up memory (${compactCommand.invocation})`}
                        icon={<Shrink className="size-3.5" aria-hidden="true" />}
                        disabled={disabled || participant.status !== 'ready' || Boolean(reservedParticipantIds?.has(participant.id))}
                        onClick={() => {
                          onCompact(participant.id, compactCommand.invocation);
                          setOpenId(null);
                        }}
                      />
                    )}
                    {participant.status === 'ended' && (
                      <IconButton
                        type="button"
                        size="sm"
                        label={`Reconnect ${participant.alias}`}
                        icon={<RotateCw className="size-3.5" aria-hidden="true" />}
                        disabled={disabled}
                        onClick={() => {
                          onReconnect(participant);
                          setOpenId(null);
                        }}
                      />
                    )}
                    <IconButton
                      type="button"
                      size="sm"
                      label={`Remove ${participant.alias} from chat`}
                      icon={<X className="size-3.5" aria-hidden="true" />}
                      disabled={disabled}
                      onClick={() => {
                        onRemove(participant.id);
                        setOpenId(null);
                      }}
                    />
                  </div>
                </PopoverPopup>
              </Popover>

              {focused && (
                <IconButton
                  type="button"
                  size="xs"
                  variant="outline"
                  label={`Remove ${participant.alias} from chat`}
                  icon={<X className="size-3" aria-hidden="true" />}
                  disabled={disabled}
                  className="pointer-events-none absolute -top-2 -right-2 size-6 rounded-full bg-card opacity-0 transition-opacity group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100"
                  onClick={() => onRemove(participant.id)}
                />
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
