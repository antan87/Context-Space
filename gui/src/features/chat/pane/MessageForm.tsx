import type { FormEventHandler, ReactNode } from 'react';
import { hasNextInQueue, type ConversationSnapshot, type RoomParticipantSnapshot } from '../../../../../src/agent/conversation-types.js';
import { limitAttention, newestLimits } from '../../../../../src/agent/usage-limits.js';
import { Button } from '../../../design/index.js';
import { PendingHopsBar } from '../AgentMessageHandoffs.js';
import {
  formatReset, handoverOptions, limitAnnouncement, memoryNotice, resumeCandidate, usageAccounts, usageAttention,
} from '../chatLimits.js';
import { LimitResume } from '../LimitResume.js';
import { McpServers } from '../McpServers.js';
import { QueuedMessages } from '../QueuedMessages.js';
import { useResetNotification } from '../resetNotification.js';
import { UsagePanel } from '../UsagePanel.js';
import { WaitingTests } from '../WaitingTests.js';
import { AgentRow } from './AgentRow.js';
import { CommandList } from './CommandList.js';
import { LimitNote } from './LimitNote.js';
import { MessageBox } from './MessageBox.js';
import { messageAvailability, nameList } from './messageTargets.js';
import { EarlierDrafts } from './OtherDrafts.js';
import { TurnSequence } from './TurnSequence.js';

type BoxProps = Omit<Parameters<typeof MessageBox>[0], 'agents' | 'tools' | 'now' | 'openAvailability'>;

/** Everything below the messages: what waits for the person, the message box with the agents it goes to, and the queue. */
export function MessageForm({ snapshot, limitedIds, now, suggestions, onSubmit, onTargets, onFocusAgent, onCommand, onCompact, onReconnect, onRemove, onHandedOver, ...box }: BoxProps & {
  snapshot: ConversationSnapshot;
  /** Agents at a limit that keeps them from answering. */
  limitedIds: ReadonlySet<string>;
  now: number;
  /** Questions the app suggests. */
  suggestions: ReactNode;
  onSubmit: FormEventHandler;
  onTargets: (participantIds: string[], everyone?: boolean) => void;
  onFocusAgent: (participantId: string) => void;
  onCommand: (text: string) => void;
  onCompact: (participantId: string, invocation: string) => void;
  onReconnect: (participant: RoomParticipantSnapshot) => void;
  onRemove: (participantId: string) => void;
  onHandedOver: () => void;
}) {
  const { room, recipients, draft, actions, availability, connected } = box;
  const { targets, leftOut } = recipients;
  const { act, pending } = actions;
  const { participants, focusedId } = room;
  const disabled = !connected || pending;
  const firstLive = room.live[0];
  const plan = snapshot.limitResume;
  // What waits for another agent's limit is not part of what goes next, or of what goes at this reset.
  const queue = snapshot.queue ?? [];
  const queued = queue.filter(({ waitsUntil, targetParticipantIds }) => waitsUntil === undefined
    || (plan && targetParticipantIds?.includes(plan.participantId))).length;
  useResetNotification(plan, participants);

  const handover = handoverOptions(snapshot, focusedId, now);
  const busy = room.running || !!room.sequence;
  const stopped = busy || plan ? null : resumeCandidate(participants, handover.from?.id ?? focusedId, now);
  // After a transfer the old account is still limited, but its request is already being handled.
  const candidate = room.shared && stopped?.id !== handover.from?.id ? null : stopped;
  const limited = participants.find(({ id }) => id === plan?.participantId) ?? candidate ?? (busy ? undefined : handover.from);
  const limitActions = limited && (
    <LimitResume participants={participants} focusedId={focusedId} plan={plan}
      queued={queued} busy={busy} candidate={candidate} now={now} disabled={disabled} act={(body) => void act(body)} handover={handover}
      onHandover={(participantId, toParticipantId) => void act({ action: 'limit-handover', participantId, toParticipantId }, onHandedOver)} />
  );
  const note = limitNote(participants, targets, leftOut, limited, now);
  const memory = memoryNotice(participants);
  const reserved = focusedId !== null && room.reservedIds.has(focusedId);
  const openAvailability = box.connecting
    ? messageAvailability({
        room,
        targets,
        connection: 'open',
        changingIds: actions.changingIds,
        queued: queue.length,
        queueBlocks: Boolean(snapshot.queuePaused || snapshot.queueHold || hasNextInQueue(queue)),
        now,
      })
    : undefined;
  return (
    <form className="shrink-0 px-4 pb-4" onSubmit={onSubmit} aria-label="Send a message">
      <div className="mx-auto max-w-[72ch]">
        {draft.earlier.length > 0 && <div className="mb-1 max-h-36 overflow-auto"><EarlierDrafts draft={draft} /></div>}
        <PendingHopsBar pendingHops={room.pendingHops} participants={participants} activeExchange={room.activeExchange} disabled={disabled}
          onHopDecision={(hopId, decision) => void act({ action: 'hop-decision', hopId, decision })}
          onContinue={() => void act({ action: 'continue-agent-talk', extraHops: 3 })} />
        <WaitingTests workspaceId={box.workspaceId} watching={room.running} />
        {!room.ended && !targets.length && room.focused?.status === 'ended' && firstLive && (
          <div role="status" className="mb-1.5 flex flex-wrap items-center justify-between gap-2 rounded-card border border-border bg-card px-2.5 py-1.5 text-xs text-muted-foreground">
            <span>{room.label} ended. Switch to an active agent to keep chatting.</span>
            <Button type="button" size="sm" variant="outline" disabled={disabled} className={box.connecting && !pending ? 'disabled:opacity-100' : undefined} onClick={() => onFocusAgent(firstLive.id)}>Focus {firstLive.alias}</Button>
          </div>
        )}
        <TurnSequence room={room} disabled={!connected || actions.switchPending} onSwitch={actions.switchTurn} />
        {suggestions}
        {/* The icons show it; a screen reader hears it when it changes. */}
        <p role="status" className="sr-only">{limitAnnouncement(usageAttention(usageAccounts(participants), now), now)}</p>
        <p role="status" className="sr-only" data-memory-notice={memory ? (memory.danger ? 'danger' : 'warning') : undefined}>{memory?.text}</p>
        <LimitNote about={note && `${plan ? `${plan.action}:${plan.state}:` : ''}${note.about}`} text={plan && !leftOut.length ? '' : note?.text ?? ''}>
          {limitActions}
        </LimitNote>
        <MessageBox {...box} now={now} openAvailability={openAvailability}
          agents={room.empty ? null : (
            <AgentRow room={room} targets={targets} leftOut={leftOut} limitedIds={limitedIds} now={now} changingIds={actions.changingIds} disabled={disabled} connecting={Boolean(box.connecting) && !pending}
              limitedId={limited?.id} limitActions={limitActions}
              usage={<UsagePanel participants={participants} now={now} disabled={disabled} handover={handover}
                onBackup={(backupParticipantId) => void act({ action: 'room-settings', backupParticipantId })}
                onAlwaysContinue={() => {
                  if (candidate) void act({ action: 'limit-resume', participantId: candidate.id, then: 'continue' });
                }} />}
              onTargets={onTargets} act={act}
              onAct={(body) => {
                const { action, participantId, value } = body;
                if ((action === 'model' || action === 'effort' || action === 'mode') && typeof participantId === 'string' && typeof value === 'string') {
                  void actions.changeConfig(action, participantId, value);
                } else void act(body);
              }}
              onCompact={onCompact} onReconnect={onReconnect} onRemove={onRemove} />
          )}
          tools={room.empty ? null : (
            <div className="flex shrink-0 items-center gap-0.5">
              {snapshot.modeName && !snapshot.mode && (
                <span className="text-xs text-muted-foreground" title="The agent decides which steps need your OK.">{snapshot.modeName}</span>
              )}
              <McpServers name={room.label} commands={room.commands} problems={room.mcpProblems}
                canRun={availability.canSend && !disabled && room.status === 'ready' && !reserved && queued === 0}
                busyReason={room.status === 'working' ? `Wait until ${room.label} finishes.` : undefined}
                onRun={onCommand} />
              <CommandList commands={room.commands} />
            </div>
          )} />
        <QueuedMessages queue={queue} participants={participants} now={now} paused={snapshot.queuePaused ?? false} hold={snapshot.queueHold ?? null}
          working={room.running} workingNames={participants.length > 1 ? room.busy.map(({ alias }) => alias) : undefined}
          ended={room.empty} disabled={disabled} act={(body, after) => void act(body, after)} keep={draft.keepQueued} />
      </div>
    </form>
  );
}

/** What the line about a limit says, and what makes it a new event. Null while nothing is stopped or left out. */
function limitNote(
  participants: readonly RoomParticipantSnapshot[], targets: readonly RoomParticipantSnapshot[],
  leftOut: readonly RoomParticipantSnapshot[], limited: RoomParticipantSnapshot | undefined, now: number,
): { about: string; text: string } | null {
  const [agent] = leftOut.length ? leftOut : limited ? [limited] : [];
  if (!agent) return null;
  const resetsAt = limitAttention(newestLimits(participants, agent.agent), now)?.resetsAt ?? null;
  const at = resetsAt === null ? null : formatReset(resetsAt, now);
  // Two reports of one reset can differ by seconds.
  const event = `${agent.id}:${resetsAt === null ? 'unknown' : Math.round(resetsAt / 600_000)}`;
  if (leftOut.length > 1) {
    return { about: `out:${leftOut.map(({ id }) => id).join()}:${event}`, text: `${nameList(leftOut)} hit their limits, so this goes to ${nameList(targets)}. They join again when their limits reset.` };
  }
  if (leftOut.length) {
    return { about: `out:${event}`, text: `${agent.alias} hit its limit, so this goes to ${nameList(targets)}. It joins again ${at ? `at ${at}` : 'when its limit resets'}.` };
  }
  const waits = at !== null && targets.length === 1 && targets[0] === agent;
  return { about: `stop:${event}`, text: `${agent.alias} hit its limit.${!at ? '' : waits ? ` What you send waits until ${at}.` : ` It resets at ${at}.`}` };
}
