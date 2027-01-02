import { Users } from 'lucide-react';
import type { RoomParticipantSnapshot, RoomTurnMode } from '../../../../../src/agent/conversation-types.js';
import { limitAttention, newestLimits } from '../../../../../src/agent/usage-limits.js';
import { Button, Checkbox, IconButton, Popover, PopoverPopup, PopoverTrigger } from '../../../design/index.js';
import { accessLook, chosenMode } from '../agentLook.js';
import { AgentSign } from '../../../components/sessions/AgentSign.js';
import { formatReset } from '../chatLimits.js';
import { AgentTalkMenu } from './AgentTalkMenu.js';
import { toggleRecipient } from './messageTargets.js';
import type { RoomView } from './roomView.js';
import { TurnOrder } from './TurnOrder.js';
import type { ConversationActions } from './useConversationActions.js';

const WAYS: { mode: RoomTurnMode; label: string }[] = [
  { mode: 'turns', label: 'In turns' },
  { mode: 'parallel', label: 'At the same time' },
];

/** With several agents: tick who gets the message, and how they answer. */
export function RecipientsMenu({ room, targets, leftOut, limitedIds, now, disabled, connecting = false, onTargets, act }: {
  room: RoomView;
  targets: readonly RoomParticipantSnapshot[];
  leftOut: readonly RoomParticipantSnapshot[];
  limitedIds: ReadonlySet<string>;
  now: number;
  disabled: boolean;
  connecting?: boolean;
  onTargets: (participantIds: string[], everyone?: boolean) => void;
  act: ConversationActions['act'];
}) {
  const count = targets.length;
  const isAll = count + leftOut.length === room.orderedLive.length && count > 1;
  return (
    <Popover>
      <PopoverTrigger render={
        <IconButton type="button" size="sm" disabled={disabled} className={connecting ? 'disabled:opacity-100' : undefined} label={count > 1 ? `Who gets this message: ${count} agents` : 'Who gets this message'}
          icon={
            <span className="relative">
              <Users className="size-4" aria-hidden="true" />
              {count > 1 && (
                <span aria-hidden="true" className="absolute -right-2.5 -top-2 grid size-4 place-items-center rounded-full bg-primary text-xs font-semibold leading-none text-primary-foreground">{count}</span>
              )}
            </span>
          } />
      } />
      <PopoverPopup side="top" align="start" aria-label="Who gets this message" className="w-72 max-w-[calc(100vw-32px)]">
        <div className="space-y-3 text-xs">
          <div className="flex items-center justify-between gap-2">
            <p className="font-semibold">Who gets this message</p>
            <Button type="button" size="sm" variant={isAll ? 'secondary' : 'outline'} aria-pressed={isAll} disabled={disabled}
              onClick={() => onTargets(room.orderedLive.map(({ id }) => id), true)}>All</Button>
          </div>
          <ul className="space-y-0.5">
            {room.orderedLive.map((participant) => {
              const { id, alias, agent } = participant;
              const mode = chosenMode(participant);
              const attention = limitedIds.has(id) ? limitAttention(newestLimits(room.participants, agent), now) : null;
              const checked = targets.some((target) => target.id === id);
              return (
                <li key={id}>
                  <label className="-mx-1 flex min-h-8 items-center gap-2 rounded-md px-1 hover:bg-accent">
                    <Checkbox checked={checked} disabled={disabled || (checked && count === 1)} aria-label={`Write to ${alias}`}
                      onCheckedChange={() => onTargets(toggleRecipient(targets, id))} />
                    <AgentSign agent={agent} />
                    <span className="shrink-0 font-medium">{alias}</span>
                    <span className="min-w-0 flex-1 truncate text-right text-muted-foreground">
                      {attention ? `Limit reached${attention.resetsAt === null ? '' : ` until ${formatReset(attention.resetsAt, now)}`}` : mode ? accessLook({ current: mode }).words : ''}
                    </span>
                  </label>
                </li>
              );
            })}
          </ul>
          {count > 1 && (
            <div className="space-y-1.5 border-t border-border pt-3">
              <p className="text-muted-foreground">They answer</p>
              <div className="flex flex-wrap items-center gap-1">
                {WAYS.map(({ mode, label }) => (
                  <Button key={mode} type="button" size="sm" variant={room.turnMode === mode ? 'secondary' : 'outline'} aria-pressed={room.turnMode === mode}
                    disabled={disabled} onClick={() => { if (room.turnMode !== mode) void act({ action: 'room-settings', turnMode: mode }); }}>{label}</Button>
                ))}
                {room.turnMode === 'turns' && (
                  <TurnOrder agents={room.orderedLive} disabled={disabled}
                    onChange={(participantIds) => void act({ action: 'turn-order', participantIds })} />
                )}
              </div>
            </div>
          )}
          <div className="flex items-center justify-between gap-2 border-t border-border pt-2 text-muted-foreground">
            <span>Agents may write to each other</span>
            <AgentTalkMenu mode={room.agentTalkMode} disabled={disabled}
              onChange={(agentTalkMode) => void act({ action: 'room-settings', agentTalkMode })} />
          </div>
        </div>
      </PopoverPopup>
    </Popover>
  );
}
