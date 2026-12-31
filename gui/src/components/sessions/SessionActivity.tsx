import type { AISession } from '../../types.js';
import { fullTimeText } from '../../lib/time.js';

function date(value: string) {
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) ? parsed : undefined;
}

/** Activity may include tools and provider events; it is not necessarily a message. */
export function SessionActivity({ session }: { session: AISession }) {
  const latest = date(session.updatedAt), started = date(session.createdAt);
  return <span className="inline-flex flex-wrap gap-x-2 gap-y-0.5">
    <span title={latest ? `Latest recorded activity: ${fullTimeText(latest)} (${Intl.DateTimeFormat().resolvedOptions().timeZone}). May include tool or provider events.` : 'This harness history has no valid activity timestamp.'}>
      {latest ? <>Last activity <time dateTime={latest.toISOString()}>{fullTimeText(latest)}</time></> : 'Last activity unknown'}
    </span>
    {started && <span className="text-muted-foreground" title={`First recorded activity: ${fullTimeText(started)}`}>
      Started <time dateTime={started.toISOString()}>{fullTimeText(started)}</time>
    </span>}
  </span>;
}
