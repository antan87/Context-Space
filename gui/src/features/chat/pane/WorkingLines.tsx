import type { ReactNode } from 'react';
import { isWaitingForPerson, type ConversationSnapshot } from '../../../../../src/agent/conversation-types.js';
import type { StepWait } from '../../../../../src/shared/step-wait.js';
import { AgentWorking } from '../AgentWorking.js';
import { StepsButton } from '../StepsLine.js';
import type { RoomView } from './roomView.js';
import { waitsForPerson, type TurnClock } from './useTurnClock.js';
import { runningStep, type TurnSteps } from './useTurnSteps.js';

const DETAIL = '. Write your next message now: Queue sends it after this turn. Press Stop to interrupt.';

/** What each agent at work is doing now, or that it waits for the person. In a chat with several agents, one line for each. */
export function WorkingLines({ snapshot, room, steps, clock, statusId, renderChecks }: {
  snapshot: ConversationSnapshot;
  room: RoomView;
  steps: TurnSteps;
  clock: TurnClock;
  /** The message box is described by the first line. */
  statusId: string;
  /** How far the checks are that an agent waits for. */
  renderChecks?: (wait: StepWait) => ReactNode;
}) {
  function stepsButton(participantId?: string): ReactNode {
    const turn = steps.liveOf(participantId);
    return turn && <StepsButton turn={turn} open={turn.key === steps.openKey} onToggle={() => steps.toggle(turn)} />;
  }
  const waiting = (id: string, name: string, participantId?: string) => (
    <div key={participantId} className="relative flex items-center gap-3 text-xs text-muted-foreground">
      <p id={id} role="status" className="min-w-0 flex-1">{name} is waiting for your answer above.</p>
      {stepsButton(participantId)}
    </div>
  );

  if (room.several && room.working.length > 0) {
    return room.working.map((agent, position) => {
      const id = position === 0 ? statusId : `${statusId}-${agent.id}`;
      if (waitsForPerson(snapshot, agent.id)) return waiting(id, agent.alias, agent.id);
      const step = runningStep(steps.liveOf(agent.id));
      return (
        <AgentWorking key={agent.id} id={id} agent={agent.agent} name={agent.alias} since={step.startedAt ?? clock.startOf(agent.turnId)}
          step={step.words} waits={step.waits} showName silent={!step.words && clock.isSilent(agent.turnId, agent.id)} detail={DETAIL}
          about={step.wait?.ci && renderChecks?.(step.wait)}>
          {stepsButton(agent.id)}
        </AgentWorking>
      );
    });
  }
  if (snapshot.status !== 'working') return null;
  if (snapshot.entries.some(isWaitingForPerson)) return waiting(statusId, room.name);
  const step = runningStep(steps.liveOf());
  return (
    <AgentWorking id={statusId} agent={snapshot.agent} name={room.name} since={step.startedAt ?? clock.startOf(snapshot.turnId)}
      step={step.words} waits={step.waits} silent={!step.words && clock.isSilent(snapshot.turnId)} detail={DETAIL}
      about={step.wait?.ci && renderChecks?.(step.wait)}>
      {stepsButton()}
    </AgentWorking>
  );
}
