import type { ReactNode } from 'react';
import { FULL_ACCESS_MODES, type ConversationModel, type RoomParticipantSnapshot } from '../../../../../src/agent/conversation-types.js';
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from '../../../design/index.js';
import { canChooseMode, chosenMode, modeLabel } from '../agentLook.js';
import { ModeOption } from '../ModeOption.js';
import type { ConversationActions } from './useConversationActions.js';

/** The model, the effort and the permission of the agent in focus. */
export function AgentSettings({ agent, disabled, connecting = false, onChange }: {
  agent: RoomParticipantSnapshot;
  disabled: boolean;
  /** True only while reconnecting, so actionable settings stay full opacity while disabled. */
  connecting?: boolean;
  onChange: ConversationActions['changeConfig'];
}) {
  const { id, alias, model, effort, mode, status } = agent;
  const idle = status === 'ready';
  const modeEnabled = canChooseMode(status);
  const current = chosenMode(agent);
  return (
    <>
      {model && (
        <Setting choices={model} value={model.current} disabled={!idle || disabled} quietDisabled={connecting && idle} label="Model" className="max-w-full min-w-0"
          onChange={(value) => void onChange('model', id, value)} />
      )}
      {effort && (
        <Setting choices={effort} value={effort.current} disabled={!idle || disabled} quietDisabled={connecting && idle} label={`Effort for ${alias}`}
          title="Effort: more thinking is slower and uses more of your limit" className="min-w-0 text-muted-foreground"
          onChange={(value) => void onChange('effort', id, value)} />
      )}
      {mode && (
        <Setting choices={mode} value={current} disabled={!modeEnabled || disabled} quietDisabled={connecting && modeEnabled} label={`What ${alias} may do without asking`}
          title="Mode: what the agent may do without asking you"
          className={`min-w-0 ${FULL_ACCESS_MODES.has(current ?? '') ? 'text-destructive' : 'text-muted-foreground'}`}
          shown={<>{modeLabel(mode, current)}{agent.nextMode ? ' (next answer)' : ''}</>}
          option={(value, label) => <ModeOption value={value} label={label} />}
          onChange={(value) => void onChange('mode', id, value)} />
      )}
    </>
  );
}

function Setting({ choices, value, disabled, quietDisabled = false, label, title, className, shown, option, onChange }: {
  choices: ConversationModel;
  value: string | undefined;
  disabled: boolean;
  quietDisabled?: boolean;
  label: string;
  title?: string;
  className: string;
  /** What the button says, when it is not the name of the choice. */
  shown?: ReactNode;
  option?: (value: string, label: string) => ReactNode;
  onChange: (value: string) => void;
}) {
  return (
    <Select value={value} disabled={disabled} onValueChange={(next) => { if (next !== null) onChange(next); }}>
      <SelectTrigger aria-label={label} title={title} variant="ghost" size="sm" className={`text-xs sm:text-xs ${className}${quietDisabled ? ' data-disabled:opacity-100' : ''}`}>
        <SelectValue>{shown ?? choices.options.find((choice) => choice.value === value)?.label ?? value}</SelectValue>
      </SelectTrigger>
      <SelectPopup side="top" alignItemWithTrigger={false}>
        {choices.options.map((choice) => (
          <SelectItem key={choice.value} value={choice.value}>{option ? option(choice.value, choice.label) : choice.label}</SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}
