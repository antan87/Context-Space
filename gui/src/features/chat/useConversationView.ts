import { useCallback, useSyncExternalStore } from 'react';
import { streamConversation } from './conversationStream.js';
import type { ConversationViewState } from './conversationViewState.js';

type View = ConversationViewState & { known: boolean };
const EMPTY: View = { snapshot: null, connection: 'connecting', known: false };

interface Subscription {
  view: View;
  listeners: Set<() => void>;
  stop: () => void;
}

const streams = new Map<string, Subscription>();

function subscribe(path: string, listener: () => void) {
  let subscription = streams.get(path);
  if (!subscription) {
    const controller = new AbortController();
    let retry: ReturnType<typeof setTimeout>;
    const stream: Subscription = {
      view: EMPTY,
      listeners: new Set(),
      stop: () => { controller.abort(); clearTimeout(retry); },
    };
    const publish = (view: View) => {
      if (controller.signal.aborted) return;
      stream.view = view;
      for (const notify of stream.listeners) notify();
    };
    const connect = async () => {
      try {
        await streamConversation(path, controller.signal, snapshot => publish({ snapshot, connection: 'open', known: true }));
      } catch {
        // The latest snapshot stays readable while the local connection recovers.
      }
      if (!controller.signal.aborted) {
        publish({ ...stream.view, connection: 'offline' });
        retry = setTimeout(() => { void connect(); }, 1000);
      }
    };
    streams.set(path, stream);
    subscription = stream;
    void connect();
  }
  subscription.listeners.add(listener);
  return () => {
    subscription.listeners.delete(listener);
    if (!subscription.listeners.size) {
      subscription.stop();
      streams.delete(path);
    }
  };
}

export const conversationPath = (workspace: string) => `/api/workspace/${encodeURIComponent(workspace)}/conversation`;

/** The menu and pane share one read-only stream per workspace. A hidden pane can keep it alive without observing updates. */
export function useConversationView(path: string | null, visible = true): View {
  const watch = useCallback((listener: () => void) => path ? subscribe(path, listener) : () => {}, [path]);
  return useSyncExternalStore(watch, () => visible && path ? streams.get(path)?.view ?? EMPTY : EMPTY, () => EMPTY);
}
