import { Columns2, ListOrdered } from 'lucide-react';
import type { ReactNode } from 'react';
import { IconButton } from '../../../design/index.js';
import { AgentSign } from '../AgentSign.js';
import type { RoomView } from './roomView.js';
import { TurnOrder } from './TurnOrder.js';
import type { ConversationActions } from './useConversationActions.js';

/** With several agents: who the next message is for, and whether all of them answer in turns or at once. */
export function MessageRecipients({ room, all, disabled, onAll, onChoose, act }: {
  room: RoomView;
  /** The message is for all of them. */
  all: boolean;
  disabled: boolean;
  onAll: (all: boolean) => void;
  onChoose: (participantId: string) => void;
  act: ConversationActions['act'];
}) {
  const inTurns = room.turnMode === 'turns';
  return (
    <div className="mb-1.5 flex flex-wrap items-center gap-1" role="group" aria-label="Message target">
      {room.participants.map(({ id, agent, alias }) => (
        <Recipient key={id} chosen={!all && id === room.focusedId} disabled={disabled} className="flex items-center gap-1"
          onClick={() => {
            onAll(false);
            if (id !== room.focusedId) onChoose(id);
          }}>
          <AgentSign agent={agent} />
          <span>@{alias}</span>
        </Recipient>
      ))}
      <Recipient chosen={all} disabled={disabled} onClick={() => onAll(!all)}>@all</Recipient>
      {all && (
        <>
          <IconButton type="button" size="xs"
            label={inTurns ? 'Turn order: Take turns (switch to Parallel)' : 'Turn order: Parallel (switch to Take turns)'}
            icon={inTurns ? <ListOrdered className="size-3.5" aria-hidden="true" /> : <Columns2 className="size-3.5" aria-hidden="true" />}
            disabled={disabled}
            onClick={() => void act({ action: 'room-settings', turnMode: inTurns ? 'parallel' : 'turns' })} />
          {inTurns && room.orderedLive.length > 1 && (
            <TurnOrder agents={room.orderedLive} disabled={disabled}
              onChange={(participantIds) => void act({ action: 'turn-order', participantIds })} />
          )}
        </>
      )}
    </div>
  );
}

function Recipient({ chosen, disabled, className = '', onClick, children }: {
  chosen: boolean; disabled: boolean; className?: string; onClick: () => void; children: ReactNode;
}) {
  return (
    <button type="button" aria-pressed={chosen} disabled={disabled} onClick={onClick}
      className={`${className} h-6 rounded-md border px-2 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 ${
        chosen ? 'border-primary bg-primary/10 text-foreground' : 'border-border bg-card text-muted-foreground hover:text-foreground'
      }`}>
      {children}
    </button>
  );
}
