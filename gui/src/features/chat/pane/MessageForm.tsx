import type { FormEventHandler, ReactNode } from 'react';
import type { ConversationSnapshot } from '../../../../../src/agent/conversation-types.js';
import { Button } from '../../../design/index.js';
import { PendingHopsBar } from '../AgentMessageHandoffs.js';
import { QueuedMessages } from '../QueuedMessages.js';
import { WaitingTests } from '../WaitingTests.js';
import { AgentStatusRow } from './AgentStatusRow.js';
import { MessageBox } from './MessageBox.js';
import { MessageRecipients } from './MessageRecipients.js';
import { EarlierDrafts } from './OtherDrafts.js';
import { TurnSequence } from './TurnSequence.js';

type BoxProps = Parameters<typeof MessageBox>[0];

/** Everything below the messages: what waits for the person, who the next message is for, the message box and the queue. */
export function MessageForm({ snapshot, suggestions, onSubmit, onAll, onFocusAgent, onCommand, onCompact, ...box }: BoxProps & {
  snapshot: ConversationSnapshot;
  /** Questions the app suggests. */
  suggestions: ReactNode;
  onSubmit: FormEventHandler;
  onAll: (all: boolean) => void;
  onFocusAgent: (participantId: string) => void;
  onCommand: (text: string) => void;
  onCompact: (participantId: string, invocation: string) => void;
}) {
  const { room, all, draft, actions, connected } = box;
  const { act, pending } = actions;
  const disabled = !connected || pending;
  const several = room.participants.length > 1;
  const firstLive = room.live[0];
  return (
    <form className="shrink-0 px-4 pb-4" onSubmit={onSubmit} aria-label="Send a message">
      <div className="mx-auto max-w-[72ch]">
        {draft.earlier.length > 0 && <div className="mb-1 max-h-36 overflow-auto"><EarlierDrafts draft={draft} /></div>}
        <PendingHopsBar pendingHops={room.pendingHops} participants={room.participants} activeExchange={room.activeExchange} disabled={disabled}
          onHopDecision={(hopId, decision) => void act({ action: 'hop-decision', hopId, decision })}
          onContinue={() => void act({ action: 'continue-agent-talk', extraHops: 3 })} />
        <WaitingTests workspaceId={box.workspaceId} watching={room.running} />
        <AgentStatusRow snapshot={snapshot} room={room} disabled={disabled} canSend={box.availability.canSend} act={act}
          onCommand={onCommand} onCompact={onCompact} onHandedOver={() => onAll(false)} />
        {!room.ended && !all && room.focused?.status === 'ended' && firstLive && (
          <div role="status" className="mb-1.5 flex flex-wrap items-center justify-between gap-2 rounded-card border border-border bg-card px-2.5 py-1.5 text-xs text-muted-foreground">
            <span>{room.label} ended. Switch to an active agent to keep chatting.</span>
            <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={() => onFocusAgent(firstLive.id)}>Focus {firstLive.alias}</Button>
          </div>
        )}
        <TurnSequence room={room} disabled={!connected || actions.switchPending} onSwitch={actions.switchTurn} />
        {suggestions}
        {several && <MessageRecipients room={room} all={all} disabled={disabled} onAll={onAll} onChoose={onFocusAgent} act={act} />}
        <MessageBox {...box} />
        <QueuedMessages queue={snapshot.queue ?? []} paused={snapshot.queuePaused ?? false} hold={snapshot.queueHold ?? null}
          working={room.running} workingNames={several ? room.busy.map(({ alias }) => alias) : undefined}
          ended={room.empty} disabled={disabled} act={(body, after) => void act(body, after)} keep={draft.keepQueued} />
      </div>
    </form>
  );
}
