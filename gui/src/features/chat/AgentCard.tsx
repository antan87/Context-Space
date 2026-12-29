import { ArrowLeft, Clock, Gauge, RotateCw, Shrink, X } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import {
  agentAccess,
  FULL_ACCESS_MODES,
  type ConversationModel,
  type RoomAgentRole,
  type RoomParticipantSnapshot,
} from '../../../../src/agent/conversation-types.js';
import { limitAttention, newestLimits } from '../../../../src/agent/usage-limits.js';
import {
  Button,
  IconButton,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from '../../design/index.js';
import { accessLook, canChooseMode, chosenMode, modeLabel } from './agentLook.js';
import { AgentSign } from '../../components/sessions/AgentSign.js';
import { memoryShare, memoryTone, usageLine } from './chatLimits.js';
import { ModeOption } from './ModeOption.js';
import { Bar } from './UsagePanel.js';

const ROLE_OPTIONS: { value: RoomAgentRole; label: string }[] = [
  { value: 'ordinary', label: 'Ordinary' },
  { value: 'builder', label: 'Builder' },
  { value: 'reviewer', label: 'Reviewer' },
  { value: 'architect', label: 'Architect' },
];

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

/** Everything about one agent of the chat, with what can be done about it. */
export function AgentCard({ participant, participants, now, reserved, changing, disabled, limitActions, usage, onAct, onCompact, onReconnect, onRemove, onClose }: {
  participant: RoomParticipantSnapshot;
  participants: readonly RoomParticipantSnapshot[];
  now: number;
  /** It still has to answer the message that is going round. */
  reserved: boolean;
  /** The app has not confirmed its last change of settings yet. Another one has to wait for it. */
  changing: boolean;
  disabled: boolean;
  /** What can be done while a limit stops this agent. */
  limitActions?: ReactNode;
  /** Every limit in this chat, behind "Usage limits". */
  usage: ReactNode;
  onAct: (body: Record<string, unknown>) => void;
  onCompact: (participantId: string, invocation: string) => void;
  onReconnect: (participant: RoomParticipantSnapshot) => void;
  onRemove: (participantId: string) => void;
  onClose: () => void;
}) {
  const [showsUsage, setShowsUsage] = useState(false);
  const { id, alias, agent, status, mode, nextMode, memoryTokens, memorySize } = participant;
  const ended = status === 'ended';
  const share = memoryShare(memoryTokens, memorySize);
  const attention = limitAttention(newestLimits(participants, agent), now);
  const compactCommand = participant.commands?.find((command) =>
    command.kind === 'command' && command.invocation.replace(/^[/$]/, '').toLowerCase() === 'compact');
  const changeDisabled = disabled || changing;
  const configDisabled = changeDisabled || status !== 'ready';

  if (showsUsage) {
    return (
      <div className="space-y-3">
        <div className="flex items-center gap-1">
          <IconButton type="button" size="sm" autoFocus label={`Back to ${alias}`} icon={<ArrowLeft className="size-4" aria-hidden="true" />} onClick={() => setShowsUsage(false)} />
          <p className="text-sm font-semibold">Usage limits</p>
        </div>
        {usage}
      </div>
    );
  }
  return (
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
      {!ended && (attention || limitActions) && (
        <section aria-label={`${alias}'s limit`} className="space-y-1.5 border-t border-border pt-3">
          {attention && (
            <p className={`text-xs font-medium ${attention.reached ? 'text-destructive' : 'text-state-needs'}`}>{usageLine(attention, now)}</p>
          )}
          {limitActions}
        </section>
      )}
      <AccessSection participant={participant} disabled={changeDisabled} others={participants.length > 1}
        onMode={(value) => onAct({ action: 'mode', participantId: id, value })} />
      <div className="space-y-2 border-t border-border pt-3">
        {participant.model && (
          <ChoiceRow name="Model" alias={alias} choice={participant.model} value={participant.model.current} disabled={configDisabled}
            onChange={(value) => onAct({ action: 'model', participantId: id, value })} />
        )}
        {participant.effort && (
          <ChoiceRow name="Effort" alias={alias} choice={participant.effort} value={participant.effort.current} disabled={configDisabled}
            onChange={(value) => onAct({ action: 'effort', participantId: id, value })} />
        )}
        {mode && (
          <ChoiceRow name="Mode" alias={alias} choice={mode} value={chosenMode(participant)} disabled={changeDisabled || !canChooseMode(status)}
            warn danger={FULL_ACCESS_MODES.has(nextMode ?? mode.current)}
            onChange={(value) => onAct({ action: 'mode', participantId: id, value })} />
        )}
        <ChoiceRow name="Role" alias={alias} choice={{ current: participant.role, options: ROLE_OPTIONS }} value={participant.role} disabled={disabled}
          onChange={(value) => onAct({ action: 'role', participantId: id, role: value })} />
        {participant.subagentsReported === false && (
          <p className="text-xs text-muted-foreground">Subagents: not reported</p>
        )}
      </div>
      <section aria-label={`${alias}'s memory`} className="space-y-1.5 border-t border-border pt-3 text-xs">
        <div className="flex min-h-6 items-center justify-between gap-2">
          <span className="text-muted-foreground">Memory</span>
          <span className="flex items-center gap-1 tabular-nums">
            {share !== null ? `${share}% used` : memoryTokens !== null ? `${memoryTokens.toLocaleString()} tokens` : 'Unknown'}
            {compactCommand && (
              <IconButton type="button" size="xs" label={`Free up memory (${compactCommand.invocation})`} icon={<Shrink className="size-3.5" aria-hidden="true" />}
                disabled={configDisabled || reserved}
                onClick={() => {
                  onCompact(id, compactCommand.invocation);
                  onClose();
                }} />
            )}
          </span>
        </div>
        {share !== null && <Bar share={share} tone={memoryTone(share)} />}
        {share !== null && memoryTokens !== null && memorySize && (
          <p className="tabular-nums text-muted-foreground">{memoryTokens.toLocaleString()} of {memorySize.toLocaleString()} tokens used</p>
        )}
      </section>
      <div className="flex items-center gap-1 border-t border-border pt-2">
        <Button type="button" size="sm" variant="ghost" className="-ml-2 mr-auto text-xs" onClick={() => setShowsUsage(true)}>
          <Gauge aria-hidden="true" />Usage limits
        </Button>
        {ended && (
          <IconButton type="button" size="sm" label={`Reconnect ${alias}`} icon={<RotateCw className="size-3.5" aria-hidden="true" />} disabled={disabled}
            onClick={() => {
              onReconnect(participant);
              onClose();
            }} />
        )}
        <IconButton type="button" size="sm" label={`Remove ${alias} from chat`} icon={<X className="size-3.5" aria-hidden="true" />} disabled={disabled}
          onClick={() => {
            onRemove(id);
            onClose();
          }} />
      </div>
    </div>
  );
}
