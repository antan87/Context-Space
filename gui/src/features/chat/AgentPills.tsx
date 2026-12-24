import { Clock, RotateCw, Shrink, X } from 'lucide-react';
import { useState } from 'react';
import {
  agentAccess,
  FULL_ACCESS_MODES,
  type ConversationModel,
  type RoomAgentRole,
  type RoomParticipantSnapshot,
} from '../../../../src/agent/conversation-types.js';
import {
  Button,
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
import { cn } from '../../lib/utils.js';
import { harnessLook } from '../../harnesses/catalogue.js';
import { accessLook, canChooseMode, chosenMode, modeLabel } from './agentLook.js';
import { AgentSign } from './AgentSign.js';
import { memoryShare } from './chatLimits.js';
import { ModeOption } from './ModeOption.js';

const ROLE_OPTIONS: { value: RoomAgentRole; label: string }[] = [
  { value: 'ordinary', label: 'Ordinary' },
  { value: 'builder', label: 'Builder' },
  { value: 'reviewer', label: 'Reviewer' },
  { value: 'architect', label: 'Architect' },
];

const PILL_TONES = {
  edits: 'border-primary/50 bg-primary/8 text-primary',
  full: 'border-destructive/50 bg-destructive/8 text-destructive',
  quiet: 'border-border bg-card text-muted-foreground',
};

/** One row of the agent's card: what it is about, and the choice. */
function ChoiceRow({ name, alias, choice, value, disabled, danger, warn, onChange }: {
  name: string;
  alias: string;
  choice: ConversationModel;
  value: string | undefined;
  disabled: boolean;
  danger?: boolean;
  /** Options that let the agent do anything say so. */
  warn?: boolean;
  onChange: (value: string) => void;
}) {
  return (
    <div className="flex items-center justify-between gap-2">
      <span className="text-xs text-muted-foreground">{name}</span>
      <Select value={value ?? choice.current} disabled={disabled} onValueChange={(next) => { if (next !== null) onChange(next); }}>
        <SelectTrigger aria-label={`${name} for ${alias}`} variant="default" size="sm" className={`h-7 max-w-44 text-xs ${danger ? 'text-destructive' : ''}`}>
          <SelectValue>{modeLabel(choice, value)}</SelectValue>
        </SelectTrigger>
        <SelectPopup>
          {choice.options.map((option) => (
            <SelectItem key={option.value} value={option.value}>
              {warn ? <ModeOption value={option.value} label={option.label} /> : option.label}
            </SelectItem>
          ))}
        </SelectPopup>
      </Select>
    </div>
  );
}

/** What this agent may do with files, and the button that changes it. It never touches another agent's permission. */
function AccessSection({ participant, disabled, others, onMode }: {
  participant: RoomParticipantSnapshot;
  disabled: boolean;
  others: boolean;
  onMode: (value: string) => void;
}) {
  const { mode, nextMode, accessModes, alias } = participant;
  if (!mode) return null;
  const working = participant.status === 'working' || participant.status === 'stopping';
  const chosen = { current: nextMode ?? mode.current };
  const edits = agentAccess(chosen) === 'edits';
  const other = edits ? accessModes?.asks : accessModes?.edits;
  return (
    <div className="space-y-2">
      <p className="text-sm">{accessLook(mode).detail}</p>
      {nextMode && (
        <p className="flex items-start gap-1.5 text-xs font-medium">
          <Clock className="mt-0.5 size-3 shrink-0" aria-hidden="true" />
          <span>{accessLook(chosen).words} from its next answer.</span>
        </p>
      )}
      {other && (
        <Button type="button" size="sm" variant="outline" className="w-full" disabled={disabled || !canChooseMode(participant.status)} onClick={() => onMode(other)}>
          {edits ? `Let ${alias} ask first` : `Let ${alias} edit`}
        </Button>
      )}
      {(working && !nextMode) || others ? (
        <p className="text-xs text-muted-foreground">
          {[working && !nextMode ? 'A change counts from its next answer.' : '', others ? 'The other agents keep their own permission.' : ''].filter(Boolean).join(' ')}
        </p>
      ) : null}
    </div>
  );
}

/** The agents in the chat by name, each with what it may do. A pill opens the agent's card. */
export function AgentPills({
  participants,
  focusedParticipantId,
  reservedParticipantIds,
  changingIds,
  disabled,
  className,
  onFocus,
  onAct,
  onCompact,
  onReconnect,
  onRemove,
}: {
  participants: readonly RoomParticipantSnapshot[];
  focusedParticipantId: string | null;
  reservedParticipantIds?: ReadonlySet<string>;
  /** Agents whose last change of settings the app has not confirmed yet. Another one has to wait for it. */
  changingIds?: ReadonlySet<string>;
  disabled: boolean;
  className?: string;
  onFocus: (participantId: string) => void;
  onAct: (body: Record<string, unknown>) => void;
  onCompact: (participantId: string, invocation: string) => void;
  onReconnect: (participant: RoomParticipantSnapshot) => void;
  onRemove: (participantId: string) => void;
}) {
  const [openId, setOpenId] = useState<string | null>(null);
  if (participants.length === 0) return null;
  // Three pills with words do not fit beside each other in the narrow panel: there the icon says it.
  const wordsClass = participants.length > 2 ? 'hidden @min-[600px]:inline' : '';

  return (
    <div className={cn('flex flex-wrap items-center gap-1.5', className)} role="group" aria-label="Active agents">
      {participants.map((participant) => {
        const { alias, agent, status, mode, nextMode } = participant;
        const ended = status === 'ended';
        const access = mode && !ended ? accessLook({ current: nextMode ?? mode.current }) : null;
        const words = ended ? 'Ended' : access && nextMode ? `${access.words} next` : access?.words;
        const Icon = access && nextMode ? Clock : access?.Icon;
        const share = memoryShare(participant.memoryTokens, participant.memorySize ?? null);
        const compactCommand = participant.commands?.find((command) =>
          command.kind === 'command' && command.invocation.replace(/^[/$]/, '').toLowerCase() === 'compact');
        const changeDisabled = disabled || Boolean(changingIds?.has(participant.id));
        const configDisabled = changeDisabled || status !== 'ready';
        const close = () => setOpenId(null);
        return (
          <Popover
            key={participant.id}
            open={openId === participant.id}
            onOpenChange={(open) => {
              setOpenId(open ? participant.id : null);
              if (open && participant.id !== focusedParticipantId && !disabled) onFocus(participant.id);
            }}
          >
            <PopoverTrigger
              render={
                <button
                  type="button"
                  data-agent-pill={alias}
                  data-access={access ? agentAccess({ current: nextMode ?? mode!.current }) : undefined}
                  title={words ? `${alias}: ${words}` : alias}
                  aria-label={[alias, words, status === 'working' ? 'working' : ''].filter(Boolean).join(', ')}
                  className={cn(
                    'flex h-7 max-w-full items-center gap-1.5 rounded-lg border pr-2 pl-1 text-xs font-medium transition-colors hover:border-border-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                    PILL_TONES[nextMode || !access ? 'quiet' : access.tone],
                    ended && 'opacity-70',
                  )}
                />
              }
            >
              <span data-testid="conversation-agent" className="flex min-w-0 items-center gap-1.5 font-semibold text-foreground">
                <span className={status === 'working' ? 'agent-working-sign' : 'inline-flex'} data-motion={harnessLook(agent)?.working ?? 'breathe'}><AgentSign agent={agent} size="md" /></span>
                <span className="truncate">{alias}</span>
              </span>
              {Icon && <Icon className="size-3.5 shrink-0" aria-hidden="true" />}
              {words && <span className={cn('whitespace-nowrap', wordsClass)}>{words}</span>}
            </PopoverTrigger>
            <PopoverPopup side="bottom" align="end" className="w-72 max-w-[calc(100vw-32px)]">
              <div className="space-y-3">
              <div className="flex items-center gap-2">
                <AgentSign agent={agent} size="lg" />
                <div className="min-w-0">
                  <p className="truncate text-sm font-semibold">{alias}</p>
                  <p className="text-xs text-muted-foreground first-letter:uppercase">
                    {participant.agentName !== alias ? `${participant.agentName} · ` : ''}{status === 'changing-model' ? 'changing settings' : status}
                  </p>
                </div>
              </div>
              <AccessSection participant={participant} disabled={changeDisabled} others={participants.length > 1}
                onMode={(value) => onAct({ action: 'mode', participantId: participant.id, value })} />
              <div className="space-y-2 border-t border-border pt-3">
                {participant.model && (
                  <ChoiceRow name="Model" alias={alias} choice={participant.model} value={participant.model.current} disabled={configDisabled}
                    onChange={(value) => onAct({ action: 'model', participantId: participant.id, value })} />
                )}
                {participant.effort && (
                  <ChoiceRow name="Effort" alias={alias} choice={participant.effort} value={participant.effort.current} disabled={configDisabled}
                    onChange={(value) => onAct({ action: 'effort', participantId: participant.id, value })} />
                )}
                {mode && (
                  <ChoiceRow name="Mode" alias={alias} choice={mode} value={chosenMode(participant)} disabled={changeDisabled || !canChooseMode(status)}
                    warn danger={FULL_ACCESS_MODES.has(nextMode ?? mode.current)}
                    onChange={(value) => onAct({ action: 'mode', participantId: participant.id, value })} />
                )}
                <ChoiceRow name="Role" alias={alias} choice={{ current: participant.role, options: ROLE_OPTIONS }} value={participant.role} disabled={disabled}
                  onChange={(value) => onAct({ action: 'role', participantId: participant.id, role: value })} />
                {share !== null && (
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="text-muted-foreground">Memory</span>
                    <span className="tabular-nums">{share}% used</span>
                  </div>
                )}
                {participant.subagentsReported === false && (
                  <p className="text-xs text-muted-foreground">Subagents: not reported</p>
                )}
              </div>
              <div className="flex items-center justify-end gap-1 border-t border-border pt-2">
                {compactCommand && (
                  <IconButton
                    type="button"
                    size="sm"
                    label={`Free up memory (${compactCommand.invocation})`}
                    icon={<Shrink className="size-3.5" aria-hidden="true" />}
                    disabled={configDisabled || Boolean(reservedParticipantIds?.has(participant.id))}
                    onClick={() => {
                      onCompact(participant.id, compactCommand.invocation);
                      close();
                    }}
                  />
                )}
                {ended && (
                  <IconButton
                    type="button"
                    size="sm"
                    label={`Reconnect ${alias}`}
                    icon={<RotateCw className="size-3.5" aria-hidden="true" />}
                    disabled={disabled}
                    onClick={() => {
                      onReconnect(participant);
                      close();
                    }}
                  />
                )}
                <IconButton
                  type="button"
                  size="sm"
                  label={`Remove ${alias} from chat`}
                  icon={<X className="size-3.5" aria-hidden="true" />}
                  disabled={disabled}
                  onClick={() => {
                    onRemove(participant.id);
                    close();
                  }}
                />
              </div>
              </div>
            </PopoverPopup>
          </Popover>
        );
      })}
    </div>
  );
}
