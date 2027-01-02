import { ChevronDown, Clock, ShieldAlert } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import type { RoomParticipantSnapshot } from '../../../../../src/agent/conversation-types.js';
import { limitAttention, newestLimits } from '../../../../../src/agent/usage-limits.js';
import { Popover, PopoverPopup, PopoverTrigger, Tooltip, TooltipPopup, TooltipTrigger } from '../../../design/index.js';
import { harnessLook } from '../../../harnesses/catalogue.js';
import { cn } from '../../../lib/utils.js';
import { AgentCard } from '../AgentCard.js';
import { accessLook, chosenMode } from '../agentLook.js';
import { AgentSign } from '../../../components/sessions/AgentSign.js';
import { formatReset, memoryShare, memoryTone, usageLine } from '../chatLimits.js';
import { toggleRecipient } from './messageTargets.js';
import { RecipientsMenu } from './RecipientsMenu.js';
import type { RoomView } from './roomView.js';
import type { ConversationActions } from './useConversationActions.js';
import { formatIn } from '../../../lib/time.js';

const RING = 2 * Math.PI * 13;
const RING_TONES = { normal: 'stroke-muted-foreground', warning: 'stroke-state-needs', danger: 'stroke-destructive' };

/** The agent's sign, with its memory as the ring around it and a shield when it may do anything. */
function SignWithState({ participant, faded }: { participant: RoomParticipantSnapshot; faded: boolean }) {
  const { agent, status, memoryTokens, memorySize } = participant;
  const share = memoryShare(memoryTokens, memorySize);
  const mode = chosenMode(participant);
  return (
    <span className="relative grid size-7 shrink-0 place-items-center">
      <svg viewBox="0 0 28 28" fill="none" strokeWidth="2" className="absolute inset-0 -rotate-90" aria-hidden="true">
        <circle cx="14" cy="14" r="13" className="stroke-border" />
        {share !== null && share > 0 && (
          <circle cx="14" cy="14" r="13" className={RING_TONES[memoryTone(share)]} strokeDasharray={`${(RING * share) / 100} ${RING}`} />
        )}
      </svg>
      <span className={cn(status === 'working' ? 'agent-working-sign' : 'inline-flex', faded && 'opacity-45')} data-motion={harnessLook(agent)?.working ?? 'breathe'}>
        <AgentSign agent={agent} />
      </span>
      {mode && status !== 'ended' && accessLook({ current: mode }).tone === 'full' && (
        <ShieldAlert className="absolute -bottom-1 -right-1 size-3.5 rounded-full bg-background text-destructive" aria-hidden="true" />
      )}
    </span>
  );
}

interface AgentRowProps {
  room: RoomView;
  /** Who the message in the box is for. */
  targets: readonly RoomParticipantSnapshot[];
  leftOut: readonly RoomParticipantSnapshot[];
  /** Agents at a limit that keeps them from answering. */
  limitedIds: ReadonlySet<string>;
  now: number;
  changingIds: ReadonlySet<string>;
  disabled: boolean;
  connecting?: boolean;
  /** The agent the limit actions are about, and those actions. */
  limitedId: string | undefined;
  limitActions: ReactNode;
  usage: ReactNode;
  onTargets: (participantIds: string[]) => void;
  act: ConversationActions['act'];
  onAct: (body: Record<string, unknown>) => void;
  onCompact: (participantId: string, invocation: string) => void;
  onReconnect: (participant: RoomParticipantSnapshot) => void;
  onRemove: (participantId: string) => void;
}

/**
 * The agents of the chat, in the message box: who gets the message, and how each of them stands. At rest an icon says
 * it, hovering says it in words, and pressing the one that is chosen opens everything about it.
 */
export function AgentRow(props: AgentRowProps) {
  const { room, targets, leftOut, disabled, onTargets, act } = props;
  const [openId, setOpenId] = useState<string | null>(null);
  const several = room.participants.length > 1;
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1" role="group" aria-label="Message target">
      {room.participants.map((participant) => (
        <AgentIcon key={participant.id} {...props} participant={participant} open={openId === participant.id}
          onOpen={(open) => setOpenId(open ? participant.id : null)} />
      ))}
      {several && (
        <RecipientsMenu room={room} targets={targets} leftOut={leftOut} limitedIds={props.limitedIds} now={props.now}
          disabled={disabled} connecting={props.connecting} onTargets={onTargets} act={act} />
      )}
    </div>
  );
}

function AgentIcon({ participant, room, targets, leftOut, now, changingIds, disabled, limitedId, limitActions, usage, open, onOpen, onTargets, onAct, onCompact, onReconnect, onRemove }: AgentRowProps & {
  participant: RoomParticipantSnapshot;
  open: boolean;
  onOpen: (open: boolean) => void;
}) {
  const { id, alias, status, mode, nextMode } = participant;
  const several = room.participants.length > 1;
  const ended = status === 'ended';
  const chosen = targets.some((target) => target.id === id);
  // Pressing the only chosen one, or one that has left, can only mean its card.
  const opens = !several || ended || (chosen && targets.length === 1);
  const attention = ended ? null : limitAttention(newestLimits(room.participants, participant.agent), now);
  const reached = Boolean(attention?.reached);
  const share = memoryShare(participant.memoryTokens, participant.memorySize);
  const access = mode && !ended ? accessLook({ current: nextMode ?? mode.current }) : null;
  const accessWords = ended ? 'Ended' : access ? `${access.words}${nextMode ? ' next' : ''}` : '';
  const isLeftOut = leftOut.some((each) => each.id === id);
  const facts = [
    accessWords,
    status === 'working' ? 'working' : '',
    share === null ? '' : `memory ${share}%`,
    attention ? usageLine(attention, now) : '',
    isLeftOut ? 'left out until its limit resets' : '',
  ].filter(Boolean);
  // Names for one or two; with more, the icons keep them on one line.
  const showsName = !ended && (opens || (chosen && targets.length === 2));
  const adds = !chosen;
  const canToggle = several && !ended && (adds || targets.length > 1);
  return (
    <span className="group/agent relative inline-flex" onContextMenu={(event) => { event.preventDefault(); onOpen(true); }}>
      <Popover open={open} onOpenChange={(next, { event }) => {
        if (!next) return onOpen(false);
        const pressed = event as MouseEvent;
        if (canToggle && (pressed.ctrlKey || pressed.metaKey)) return onTargets(toggleRecipient(targets, id));
        if (!opens) return disabled ? undefined : onTargets([id]);
        onOpen(true);
      }}>
        <Tooltip>
          <TooltipTrigger render={
            <PopoverTrigger render={
              <button type="button" data-agent-pill={alias} data-access={access?.words} aria-pressed={several ? chosen : undefined}
                aria-label={[alias, ...facts].join(', ')}
                className={cn(
                  'flex h-8 items-center gap-1 rounded-lg border px-0.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                  chosen && several ? 'border-primary bg-primary/10' : 'border-transparent hover:bg-accent',
                  ended && 'opacity-60',
                )} />
            } />
          }>
            <span data-testid="conversation-agent" className="flex items-center gap-1">
              <SignWithState participant={participant} faded={reached} />
              {showsName && <span className={cn('max-w-28 truncate', several && (opens ? 'hidden @min-[440px]:inline' : 'mr-1.5 hidden @min-[560px]:inline'))}>{alias}</span>}
            </span>
            {attention && (
              <span data-limit-notice={reached ? 'reached' : 'near'} className="flex items-center gap-1 text-state-needs">
                <Clock className="absolute -left-1 -top-1 size-3.5 rounded-full bg-background @min-[440px]:static @min-[440px]:bg-transparent" aria-hidden="true" />
                {reached && attention.resetsAt !== null && (
                  <span className="hidden tabular-nums @min-[440px]:inline">{formatReset(attention.resetsAt, now)}</span>
                )}
              </span>
            )}
            {opens && !ended && <ChevronDown className="mr-1 size-3 text-muted-foreground" aria-hidden="true" />}
          </TooltipTrigger>
          <TooltipPopup className="max-w-72 text-left">
            <span className="block font-medium">{alias}</span>
            <span className="block text-muted-foreground">{[accessWords, share === null ? '' : `memory ${share}%`].filter(Boolean).join(' · ')}</span>
            {attention && <span className="block">{usageLine(attention, now)}{reached && attention.resetsAt !== null ? `, in ${formatIn(attention.resetsAt, now)}` : ''}</span>}
            {isLeftOut && <span className="block">Left out until then. It joins again by itself.</span>}
          </TooltipPopup>
        </Tooltip>
        <PopoverPopup side="top" align="start" aria-label={`About ${alias}`} className="w-80 max-w-[calc(100vw-32px)]">
          <AgentCard participant={participant} participants={room.participants} now={now} reserved={room.reservedIds.has(id)} changing={changingIds.has(id)}
            disabled={disabled} limitActions={limitedId === id ? limitActions : undefined} usage={usage}
            onAct={onAct} onCompact={onCompact} onReconnect={onReconnect} onRemove={onRemove} onClose={() => onOpen(false)} />
        </PopoverPopup>
      </Popover>
      {canToggle && !open && (
        <button type="button" disabled={disabled} aria-label={adds ? `Also write to ${alias}` : `Leave out ${alias}`} title={adds ? `Also write to ${alias}` : `Leave out ${alias}`}
          onClick={() => onTargets(toggleRecipient(targets, id))}
          className="pointer-events-none absolute -right-1.5 -top-1.5 z-10 grid size-4 place-items-center rounded-full border border-primary bg-card text-xs leading-none text-primary opacity-0 after:absolute after:-inset-1 hover:bg-primary hover:text-primary-foreground focus-visible:pointer-events-auto focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring group-hover/agent:pointer-events-auto group-hover/agent:opacity-100">
          <span aria-hidden="true">{adds ? '+' : '×'}</span>
        </button>
      )}
    </span>
  );
}
