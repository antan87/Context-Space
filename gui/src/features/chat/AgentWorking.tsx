import { useEffect, useState } from 'react';
import { HarnessIcon } from '../../components/icons/HarnessIcon.js';
import { harnessLook } from '../../harnesses/catalogue.js';
import { formatElapsed } from './chatWork.js';

/**
 * The agent at work: its own sign moves, its name and "is working" shimmer, and a quiet clock counts
 * the turn. The sentence after it stays for screen readers, as the message box's description.
 */
export function AgentWorking({ id, agent, name, since, detail }: {
  id: string; agent: string; name: string; since: number; detail: string;
}) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const seconds = Math.max(0, Math.floor((now - since) / 1000));
  return (
    <p id={id} role="status" data-agent-working="" className="flex items-center gap-2 text-xs text-muted-foreground">
      <span className="agent-working-sign" data-motion={harnessLook(agent)?.working ?? 'breathe'}><HarnessIcon harness={agent} className="size-3.5" /></span>
      <span className="agent-working-words font-medium">{name} is working</span>
      <span className="agent-working-dots -ml-2" aria-hidden="true" />
      <span className="tabular-nums" aria-hidden="true" data-agent-working-elapsed="">{formatElapsed(seconds)}</span>
      <span className="sr-only">{detail}</span>
    </p>
  );
}
