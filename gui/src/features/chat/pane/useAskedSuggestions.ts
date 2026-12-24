import { useMemo, useState } from 'react';
import type { ConversationSnapshot } from '../../../../../src/agent/conversation-types.js';
import { normalizeSuggestionText } from '../../pulls/pullRequestLinks.js';

const NONE: ReadonlySet<string> = new Set();

/** Which suggested questions were asked in this chat already: pressed here, or written by the person in the same words. */
export function useAskedSuggestions(workspaceKey: string, snapshot: ConversationSnapshot | null) {
  const [byChat, setByChat] = useState<Record<string, ReadonlySet<string>>>({});
  const chat = snapshot ? `${workspaceKey}:${snapshot.id}` : null;
  const texts = useMemo(() => {
    const said = new Set<string>();
    for (const entry of snapshot?.entries ?? []) if (entry.kind === 'user') said.add(normalizeSuggestionText(entry.text));
    for (const { text } of snapshot?.queue ?? []) said.add(normalizeSuggestionText(text));
    return said;
  }, [snapshot?.entries, snapshot?.queue]);
  return {
    ids: (chat ? byChat[chat] : undefined) ?? NONE,
    texts,
    mark(id: string) {
      if (chat) setByChat((current) => current[chat]?.has(id) ? current : { ...current, [chat]: new Set(current[chat]).add(id) });
    },
  };
}
