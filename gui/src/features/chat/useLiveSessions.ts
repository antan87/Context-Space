import { useMemo } from 'react';

import { liveSessions, type LiveSessions } from '../../components/sessions/liveSessions.js';
import { useChatAttention } from './useChatAttention.js';
import { useRunningTerminals } from '../../lib/requests/useRunningTerminals.js';

export { RUNNING_TERMINALS_KEY } from '../../lib/requests/useRunningTerminals.js';

/** Where each CLI is running. `now` is when the list was read, so "working" and "stops in" are judged at that moment. */
export function useLiveSessions(): { live: ReadonlyMap<string, LiveSessions>; assistants: ReadonlyMap<string, LiveSessions>; now: number } {
  const query = useRunningTerminals();
  const { waiting } = useChatAttention();
  const now = query.dataUpdatedAt;
  const live = useMemo(() => liveSessions(query.data ?? [], waiting, now), [query.data, waiting, now]);
  const assistants = useMemo(() => liveSessions(
    (query.data ?? []).filter(terminal => terminal.target !== 'shell'), waiting, now,
  ), [query.data, waiting, now]);
  return { live, assistants, now };
}
