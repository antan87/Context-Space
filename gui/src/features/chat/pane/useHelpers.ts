import { useCallback, useMemo, useState } from 'react';
import type { ConversationSnapshot, ConversationSubagent } from '../../../../../src/agent/conversation-types.js';

/** The helpers that agents started, under the entry they were started at: which lists are open, and whose messages are shown. */
export function useHelpers(snapshot: ConversationSnapshot | null) {
  const id = snapshot?.id ?? null;
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set());
  const [traced, setTraced] = useState<{ id: string | null; sessionId: string | null }>({ id: null, sessionId: null });
  const byEntry = useMemo(() => {
    const groups = new Map<number, ConversationSubagent[]>();
    const last = Math.max(0, (snapshot?.entries.length ?? 0) - 1);
    for (const helper of snapshot?.subagents ?? []) {
      const at = Math.min(Math.max(0, helper.anchorEntryIndex), last);
      const group = groups.get(at);
      if (group) group.push(helper);
      else groups.set(at, [helper]);
    }
    return groups;
  }, [snapshot]);
  return {
    byEntry, open,
    toggle: useCallback((key: string) => setOpen((current) => {
      const next = new Set(current);
      if (!next.delete(key)) next.add(key);
      return next;
    }), []),
    traced: traced.id === id && traced.sessionId ? snapshot?.subagents?.find(({ sessionId }) => sessionId === traced.sessionId) ?? null : null,
    trace: useCallback((sessionId: string | null) => setTraced({ id, sessionId }), [id]),
  };
}

export type Helpers = ReturnType<typeof useHelpers>;
