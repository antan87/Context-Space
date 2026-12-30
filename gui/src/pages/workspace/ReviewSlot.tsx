import { useCallback, type ComponentProps } from 'react';
import { CodeWindowSlot } from '../../features/changes/CodeWindowSlot.js';
import { chatLayout } from '../../lib/places/chatLayout.js';
import { useFloatingChat } from '../../lib/places/floatingChatStore.js';
import { focusWorkspaceChat } from '../../features/chat/focusChat.js';
import { useChatAttention } from '../../features/chat/useChatAttention.js';
import type { WorkspaceSection } from '../../features/workspace-shell/destinations.js';
import { openBoardStep } from '../../features/workspace-shell/openRequests.js';
import type { Feature } from '../../types.js';
import type { ShowToast } from './types.js';
import type { Ask } from './useAsk.js';

/** Review, over the part it covers, with its ways to the chat and the Board. */
export function ReviewSlot({ workspace, section, cover, placement, roomBeside, ask, onSection, showToast }: {
  workspace: Feature;
  section: WorkspaceSection;
  cover: HTMLElement | null;
  placement: ComponentProps<typeof CodeWindowSlot>['chatPlacement'];
  roomBeside: boolean;
  ask: Ask;
  onSection: (section: WorkspaceSection) => void;
  showToast?: ShowToast;
}) {
  const id = workspace.branchName;
  const inTerminal = useFloatingChat().modes[id] === 'cli';
  const chatWaiting = useChatAttention().open.find((request) => request.workspaceId === id);
  const showChat = useCallback(() => {
    if (roomBeside) chatLayout.setHidden(false);
    // Also from the Terminal view: Review's entry stays behind a new one, so Browser Back returns to the parked Review
    else onSection('chat');
    focusWorkspaceChat(id);
  }, [id, roomBeside, onSection]);
  return (
    <CodeWindowSlot
      ws={workspace}
      cover={cover}
      chatPlacement={placement}
      chatWaiting={chatWaiting}
      onShowChat={showChat}
      showToast={showToast}
      askInCLI={ask.askAbout}
      askAI={ask.askInChat}
      returnTo={section === 'chat' ? inTerminal ? 'terminal' : 'conversation' : section === 'overview' ? 'overview' : section === 'goal' ? 'goal' : 'board'}
      onOpenStep={(step) => {
        openBoardStep(id, step);
        if (section !== 'board') onSection('board');
      }}
    />
  );
}
