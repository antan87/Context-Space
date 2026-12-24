import { MessagesSquare } from 'lucide-react';
import type { RoomAgentTalkMode } from '../../../../../src/agent/conversation-types.js';
import { IconButton, Menu, MenuItem, MenuPopup, MenuTrigger } from '../../../design/index.js';

const CHOICES: { mode: RoomAgentTalkMode; short: string; label: string }[] = [
  { mode: 'auto', short: 'Auto (3)', label: 'Auto (3 hops)' },
  { mode: 'ask', short: 'Ask', label: 'Ask first' },
  { mode: 'off', short: 'Off', label: 'Off' },
];

/** Whether the agents may write to each other. */
export function AgentTalkMenu({ mode, disabled, onChange }: {
  mode: RoomAgentTalkMode;
  disabled: boolean;
  onChange: (mode: RoomAgentTalkMode) => void;
}) {
  return (
    <Menu>
      <MenuTrigger render={
        <IconButton type="button" size="sm" label={`Agent talk: ${CHOICES.find((choice) => choice.mode === mode)?.short ?? 'Off'}`}
          icon={<MessagesSquare className="size-3.5" aria-hidden="true" />} disabled={disabled} />
      } />
      <MenuPopup side="top" align="start">
        {CHOICES.map((choice) => (
          <MenuItem key={choice.mode} onClick={() => onChange(choice.mode)}>{choice.label}{choice.mode === mode ? ' · on' : ''}</MenuItem>
        ))}
      </MenuPopup>
    </Menu>
  );
}
