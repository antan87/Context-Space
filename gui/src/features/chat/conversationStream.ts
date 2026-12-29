import type { ConversationSnapshot } from '../../../../src/agent/conversation-types.js';
import { applyChanges, CHAT_CHANGES, type Change } from '../../../../src/agent/conversation-changes.js';
import { dashboardSessionFetch } from '../../lib/requests/terminals.js';

/** Off once a change did not fit: from then on this page asks for the whole chat every time, which always works. */
let changesFit = true;

/** Follows a chat: the server sends all of it first, then what changed. `receive` always gets the whole chat. */
export async function streamConversation(
  path: string, signal: AbortSignal, receive: (snapshot: ConversationSnapshot | null) => void,
): Promise<void> {
  const response = await dashboardSessionFetch(path, {
    signal, headers: { Accept: changesFit ? `text/event-stream; ${CHAT_CHANGES}` : 'text/event-stream' },
  });
  if (!response.ok || !response.body) throw new Error('Could not open the conversation.');
  const stream = response.body.pipeThrough(new TextDecoderStream()).getReader();
  try {
    let buffer = '';
    let chat: ConversationSnapshot | null = null;
    const read = (message: ConversationSnapshot | null | Change[]) => {
      if (!Array.isArray(message)) return message;
      try {
        return applyChanges(chat, message);
      } catch (error) {
        changesFit = false;
        throw error;
      }
    };
    for (;;) {
      const { done, value } = await stream.read();
      if (done) return;
      buffer += value;
      // The server emits one JSON data line per SSE frame, plus heartbeat comments.
      let end = buffer.indexOf('\n');
      while (end !== -1) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 1);
        if (line.startsWith('data: ')) receive(chat = read(JSON.parse(line.slice(6))));
        end = buffer.indexOf('\n');
      }
    }
  } finally {
    await stream.cancel().catch(() => undefined);
    stream.releaseLock();
  }
}
