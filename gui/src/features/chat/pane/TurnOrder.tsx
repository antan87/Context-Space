import { ArrowDown, ArrowUp } from 'lucide-react';
import type { RoomParticipantSnapshot } from '../../../../../src/agent/conversation-types.js';
import { Button, IconButton, Popover, PopoverPopup, PopoverTrigger } from '../../../design/index.js';
import { AgentSign } from '../../../components/sessions/AgentSign.js';

/** Who answers first when the agents take turns. */
export function TurnOrder({ agents, disabled, onChange }: {
  /** In the order they answer now. */
  agents: readonly RoomParticipantSnapshot[];
  disabled: boolean;
  onChange: (participantIds: string[]) => void;
}) {
  const first = agents[0];
  if (!first) return null;
  const move = (from: number, to: number) => {
    const ids = agents.map(({ id }) => id);
    ids.splice(to, 0, ...ids.splice(from, 1));
    onChange(ids);
  };
  return (
    <Popover>
      <PopoverTrigger render={
        <Button type="button" size="sm" variant="outline" aria-label="Change turn order" disabled={disabled}
          className="h-6 px-2 text-xs font-medium text-muted-foreground shadow-none hover:text-foreground">
          <span>1st:</span>
          <AgentSign agent={first.agent} />
          <span>{first.alias}</span>
        </Button>
      } />
      <PopoverPopup side="top" className="w-64 p-3">
        <p className="text-xs font-semibold text-foreground">Turn order</p>
        <p className="mb-2 text-xs text-muted-foreground">Who answers first in Take turns mode.</p>
        <ul className="space-y-1.5">
          {agents.map(({ id, agent, alias }, index) => (
            <li key={id} className="flex items-center gap-1.5 text-xs">
              <span className="w-4 shrink-0 text-right tabular-nums text-muted-foreground">{index + 1}</span>
              <AgentSign agent={agent} />
              <span className="min-w-0 flex-1 truncate font-medium text-foreground">{alias}</span>
              {index > 0 && (
                <Button type="button" size="sm" variant="ghost" className="h-6 px-1.5 text-xs" disabled={disabled}
                  onClick={() => move(index, 0)}>1st</Button>
              )}
              <IconButton type="button" size="xs" label={`Move ${alias} earlier`} icon={<ArrowUp className="size-3" aria-hidden="true" />}
                disabled={index === 0 || disabled} onClick={() => move(index, index - 1)} />
              <IconButton type="button" size="xs" label={`Move ${alias} later`} icon={<ArrowDown className="size-3" aria-hidden="true" />}
                disabled={index === agents.length - 1 || disabled} onClick={() => move(index, index + 1)} />
            </li>
          ))}
        </ul>
      </PopoverPopup>
    </Popover>
  );
}
