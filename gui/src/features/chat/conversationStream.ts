import type { ConversationSnapshot } from '../../../../src/agent/conversation-types.js';
import { dashboardSessionFetch } from '../terminal/client.js';

export async function streamConversation(
  path: string, signal: AbortSignal, receive: (snapshot: ConversationSnapshot | null) => void,
): Promise<void> {
  const response = await dashboardSessionFetch(path, { signal });
  if (!response.ok || !response.body) throw new Error('Could not open the conversation.');
  const stream = response.body.pipeThrough(new TextDecoderStream()).getReader();
  try {
    let buffer = '';
    for (;;) {
      const { done, value } = await stream.read();
      if (done) return;
      buffer += value;
      // The server emits one JSON data line per SSE frame, plus heartbeat comments.
      let end = buffer.indexOf('\n');
      while (end !== -1) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 1);
        if (line.startsWith('data: ')) receive(JSON.parse(line.slice(6)));
        end = buffer.indexOf('\n');
      }
    }
  } finally {
    await stream.cancel().catch(() => undefined);
    stream.releaseLock();
  }
}
