import { useSyncExternalStore } from 'react';
import { messageTime, midnight } from './messageTimeText.js';

/** When today began. All messages share one clock, and are drawn again only when the day changes. */
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | undefined;
function subscribe(listener: () => void) {
  listeners.add(listener);
  timer ??= setInterval(() => listeners.forEach((tell) => tell()), 60_000);
  return () => {
    listeners.delete(listener);
    if (listeners.size) return;
    clearInterval(timer);
    timer = undefined;
  };
}

/** When a message was written; the full date is in the tooltip. */
export function MessageTime({ at }: { at: number }) {
  const today = useSyncExternalStore(subscribe, () => midnight(Date.now()));
  const when = new Date(at);
  return (
    <time dateTime={when.toISOString()} title={when.toLocaleString(undefined, { dateStyle: 'full', timeStyle: 'short' })}
      className="shrink-0 font-normal tabular-nums text-muted-foreground">{messageTime(at, today)}</time>
  );
}
