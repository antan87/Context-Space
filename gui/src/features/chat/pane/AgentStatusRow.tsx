import type { ConversationSnapshot } from '../../../../../src/agent/conversation-types.js';
import { useClockTick } from '../../../lib/useClockTick.js';
import { handoverOptions, resumeCandidate, usageNow } from '../chatLimits.js';
import { LimitResume } from '../LimitResume.js';
import { McpServers } from '../McpServers.js';
import { MemoryLimitsPopover } from '../MemoryLimitsPopover.js';
import { CommandList } from './CommandList.js';
import type { RoomView } from './roomView.js';
import type { ConversationActions } from './useConversationActions.js';

/** How the agents stand, above the message box: memory and limits, MCP servers, and what they can be asked for by name. */
export function AgentStatusRow({ snapshot, room, disabled, canSend, act, onCommand, onCompact, onHandedOver }: {
  snapshot: ConversationSnapshot;
  room: RoomView;
  disabled: boolean;
  /** A message to the agents it is written for would go now. */
  canSend: boolean;
  act: ConversationActions['act'];
  onHandedOver: () => void;
  /** Sends a command to the agent in focus. */
  onCommand: (text: string) => void;
  onCompact: (participantId: string, invocation: string) => void;
}) {
  const { participants, focusedId, reservedIds, label, running } = room;
  const now = usageNow(useClockTick(), participants);
  const handover = handoverOptions(snapshot, focusedId, now);
  const busy = running || !!room.sequence;
  const stopped = busy || snapshot.limitResume ? null : resumeCandidate(participants, handover.from?.id ?? focusedId, now);
  // After a transfer the old account is still limited, but its request is already being handled.
  const candidate = room.shared && stopped?.id !== handover.from?.id ? null : stopped;
  const queued = snapshot.queue?.length ?? 0;
  const isReserved = focusedId !== null && reservedIds.has(focusedId);
  return (
    <div className="mb-1 flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
      <MemoryLimitsPopover participants={participants} focusedParticipantId={focusedId} reservedParticipantIds={reservedIds}
        disabled={disabled} onCompact={onCompact}
        planned={snapshot.limitResume !== undefined}
        handover={handover} onBackup={(backupParticipantId) => void act({ action: 'room-settings', backupParticipantId })}
        onAlwaysContinue={() => {
          if (candidate) void act({ action: 'limit-resume', participantId: candidate.id, then: 'continue' });
        }}
        onRemove={(participantId) => void act({ action: 'remove', participantId })} />
      <LimitResume participants={participants} focusedId={focusedId} plan={snapshot.limitResume}
        queued={queued} busy={busy} candidate={candidate} now={now} disabled={disabled} act={(body) => void act(body)}
        handover={handover}
        onHandover={(participantId, toParticipantId) => void act({ action: 'limit-handover', participantId, toParticipantId }, onHandedOver)} />
      <div className="flex shrink-0 items-center gap-1">
        {snapshot.modeName && !snapshot.mode && (
          <span className="text-xs text-muted-foreground" title="The agent decides which steps need your OK.">{snapshot.modeName}</span>
        )}
        <McpServers name={label} commands={room.commands} problems={room.mcpProblems}
          canRun={canSend && !disabled && room.status === 'ready' && !isReserved && queued === 0}
          busyReason={room.status === 'working' ? `Wait until ${label} finishes.` : undefined}
          onRun={onCommand} />
        <CommandList commands={room.commands} />
      </div>
    </div>
  );
}
