import { useEffect } from 'react';
import { isChatToggleKey } from '../../lib/keys/chatToggleKey.js';
import { chatLayout } from '../../lib/places/chatLayout.js';
import type { WorkspaceSection } from '../../features/workspace-shell/destinations.js';

/**
 * Ctrl+` (Cmd+J): with a destination open, Expand it or show the chat beside it again (where there is no room for both,
 * the chat takes the page); on the chat alone, the Board opens beside it. Review counts as the destination while it is open.
 */
export function useChatToggle({ section, enabled, roomBeside, reviewOpen, onSection }: {
  section: WorkspaceSection;
  enabled: boolean;
  roomBeside: boolean;
  reviewOpen: boolean;
  onSection: (section: WorkspaceSection) => void;
}) {
  useEffect(() => {
    if (!enabled) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!isChatToggleKey(event)) return;
      event.preventDefault();
      // An open Review is the destination beside the chat. Where the two do not fit, Review takes the key itself and runs its own
      // Show chat, which also keeps its place in the history.
      if (reviewOpen) {
        if (roomBeside) chatLayout.toggleHidden();
      } else if (section === 'chat') {
        if (!roomBeside) return;
        chatLayout.setHidden(false);
        onSection('board');
      } else if (roomBeside) {
        chatLayout.toggleHidden();
      } else {
        onSection('chat');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [enabled, section, roomBeside, reviewOpen, onSection]);
}
