import { useEffect, useRef, useState } from 'react';
import type { ConversationSnapshot } from '../../../../../src/agent/conversation-types.js';

/**
 * What a screen reader says: a new notice (a refused model, effort or mode change, a stopped agent), once. Notices already
 * there when a chat opens are not read out.
 */
export function useNoticeAnnouncement(snapshot: ConversationSnapshot | null): string {
  const count = snapshot?.entries.reduce((sum, entry) => sum + (entry.kind === 'notice' ? 1 : 0), 0) ?? 0;
  const seen = useRef<{ id: string; count: number } | null>(null);
  const [announcement, setAnnouncement] = useState('');
  useEffect(() => {
    const id = snapshot?.id;
    if (!id) return;
    const before = seen.current;
    seen.current = { id, count };
    if (before?.id !== id || count <= before.count) return;
    const latest = snapshot.entries.findLast((entry) => entry.kind === 'notice');
    if (latest?.kind === 'notice') setAnnouncement(latest.text);
  }, [snapshot, count]);
  return announcement;
}
