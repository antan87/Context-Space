import { reviewChatPlacement, type ReviewChatPlacement } from '../../features/chat/chatLayout.js';
import type { WorkspaceSection } from '../../features/workspace-shell/destinations.js';

/** What of the workspace is on screen: the chat, the open part, or both side by side. */
export function arrangePanes({ section, archived, reviewOpen, roomBeside, chatHidden }: {
  section: WorkspaceSection;
  archived: boolean;
  reviewOpen: boolean;
  roomBeside: boolean;
  chatHidden: boolean;
}): { chat: boolean; panel: boolean; reviewBeside: boolean; reviewPlacement: ReviewChatPlacement } {
  const reviewPlacement = reviewChatPlacement(roomBeside, chatHidden);
  const beside = reviewPlacement === 'beside';
  // Review lies beside the chat while it is open and there is room; otherwise it has the page to itself.
  const reviewBeside = reviewOpen && !archived && beside;
  return {
    reviewPlacement, reviewBeside,
    // A Review with the page to itself covers the chat, which then counts as off screen: the dock is hidden (no Tab into it) and
    // does not mark a question seen.
    chat: !archived && (beside || (section === 'chat' && !reviewOpen)),
    panel: section !== 'chat' || reviewBeside,
  };
}
