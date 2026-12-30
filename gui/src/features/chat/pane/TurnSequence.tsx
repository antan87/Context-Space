import { Button } from '../../../design/index.js';
import { AgentSign } from '../../../components/sessions/AgentSign.js';
import type { RoomView } from './roomView.js';
import type { ConversationActions } from './useConversationActions.js';

/** Agents answer one after another: whose turn it is, and who can take it over now. */
export function TurnSequence({ room, disabled, onSwitch }: {
  room: RoomView;
  disabled: boolean;
  onSwitch: ConversationActions['switchTurn'];
}) {
  const { sequence, sequenceAgent, sequenceNext } = room;
  if (!sequence || sequenceNext.length === 0) return null;
  return (
    <div role="region" aria-label="Active turn sequence"
      className="mb-1.5 flex flex-wrap items-center gap-1.5 rounded-card border border-border bg-card px-2.5 py-1.5 text-xs">
      {sequenceAgent && (
        <span className="inline-flex items-center gap-1 text-muted-foreground">
          <span>Turn:</span>
          <AgentSign agent={sequenceAgent.agent} />
          <span className="font-semibold text-foreground">{sequenceAgent.alias}</span>
        </span>
      )}
      <span className="text-muted-foreground">Switch to:</span>
      {sequenceNext.map((next) => (
        <Button key={next.id} type="button" size="sm" variant="outline" className="h-6 px-2 text-xs font-medium shadow-none"
          disabled={disabled} title={`Switch turn to ${next.alias} now`}
          onClick={() => void onSwitch({
            participantId: next.id,
            expectedSequenceId: sequence.sequenceId,
            expectedActiveParticipantId: sequence.activeParticipantId,
            expectedActiveTurnId: sequence.activeTurnId,
          })}>
          <AgentSign agent={next.agent} />
          <span>{next.alias}</span>
        </Button>
      ))}
    </div>
  );
}
