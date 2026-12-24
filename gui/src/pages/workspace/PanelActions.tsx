import { PanelLeftClose, PanelLeftOpen, X } from 'lucide-react';
import { useLocation } from 'react-router-dom';
import { IconButton } from '../../design/index.js';
import { chatLayout } from '../../features/chat/chatLayout.js';
import { stepsReturnSection, stepsReturnToReview } from '../../features/chat/chatRoute.js';
import { focusWorkspaceChat } from '../../features/chat/focusChat.js';
import { parseSection, type WorkspaceSection } from '../../features/workspace-shell/destinations.js';
import { reopenCodeWindow } from '../../features/workspace-shell/openRequests.js';

/** Gives the open part the whole width, and closes it. The keyboard then goes to the chat's message box: the menu item that opened the part may be folded away. */
export function PanelActions({ workspaceId, section, archived, roomBeside, chatHidden, onSection }: {
  workspaceId: string;
  section: WorkspaceSection;
  archived: boolean;
  roomBeside: boolean;
  chatHidden: boolean;
  onSection: (section: WorkspaceSection) => void;
}) {
  const { state } = useLocation();
  const closeSteps = () => {
    onSection(parseSection(stepsReturnSection(state)));
    if (stepsReturnToReview(state)) reopenCodeWindow(workspaceId);
    focusWorkspaceChat(workspaceId);
  };
  const close = () => {
    onSection('chat');
    focusWorkspaceChat(workspaceId);
  };
  return <>
    {roomBeside && !archived && (
      <IconButton size="sm" onClick={() => chatLayout.toggleHidden()}
        label={chatHidden ? 'Show the chat beside this' : 'Hide the chat and give this the whole width'}
        icon={chatHidden ? <PanelLeftOpen /> : <PanelLeftClose />} />
    )}
    {section === 'steps' ? <IconButton size="sm" label="Close the steps" icon={<X />} onClick={closeSteps} />
      : !archived && <IconButton size="sm" label="Close this panel and give the chat the whole screen" icon={<X />} onClick={close} />}
  </>;
}
