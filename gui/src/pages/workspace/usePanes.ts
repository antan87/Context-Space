import { useState } from 'react';
import { useMediaQuery } from '../../design/index.js';
import { CHAT_LAYOUT, fittingChatPercent, hasRoomBeside, useChatLayout } from '../../features/chat/chatLayout.js';
import { useElementWidth } from '../../lib/useElementWidth.js';

/** How the chat and the open part share the width. The chat is the centre: a part opens beside it when there is room, and by itself when not. */
export function usePanes() {
  const { percent, hidden } = useChatLayout();
  const [body, setBody] = useState<HTMLDivElement | null>(null);
  const width = useElementWidth(body);
  const wide = useMediaQuery('(min-width: 901px)');
  return {
    body, setBody,
    /** The chat and a part fit side by side. */
    roomBeside: wide && hasRoomBeside(width),
    /** The person gave the part the whole width. */
    chatHidden: hidden,
    // The Board keeps its share of the width; the chat takes what is left beside the divider and the rail. The saved share is
    // held back on a narrow body so the Board always keeps room.
    chatPercent: fittingChatPercent(percent, width),
    maxChatPercent: fittingChatPercent(CHAT_LAYOUT.maxPercent, width),
  };
}
