import { useSyncExternalStore } from 'react';
import { dateTimeText, useTimeFormat } from '../../lib/time.js';
import { messageTime } from './messageTimeText.js';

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
  useTimeFormat();
  const today = useSyncExternalStore(subscribe, () => new Date().setHours(0, 0, 0, 0));
  return (
    <time dateTime={new Date(at).toISOString()} title={dateTimeText(at, { year: true, weekday: 'long' })}
      className="shrink-0 font-normal tabular-nums text-muted-foreground">{messageTime(at, today)}</time>
  );
}
