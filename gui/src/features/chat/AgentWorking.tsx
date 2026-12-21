import { useEffect, useState } from 'react';
import { HarnessIcon } from '../../components/icons/HarnessIcon.js';
import { formatElapsed } from './chatWork.js';

const QUIET_SECONDS = 60;

/**
 * The agent at work: its own sign moves, its name and "is working" shimmer, and a quiet clock counts
 * the turn. The sentence after it stays for screen readers, as the message box's description. An agent that has
 * shown nothing for a minute may be frozen, so the way out is said then.
 */
export function AgentWorking({ id, agent, name, since, detail, silent = false }: {
  id: string; agent: string; name: string; since: number; detail: string;
  /** Nothing from the agent has shown since the turn began. */
  silent?: boolean;
}) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const seconds = Math.max(0, Math.floor((now - since) / 1000));
  return (
    <p id={id} role="status" data-agent-working="" className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
      <span className="agent-working-sign" data-agent={agent}><HarnessIcon harness={agent} className="size-3.5" /></span>
      <span className="agent-working-words font-medium">{name} is working</span>
      <span className="agent-working-dots -ml-2" aria-hidden="true" />
      <span className="tabular-nums" aria-hidden="true" data-agent-working-elapsed="">{formatElapsed(seconds)}</span>
      <span className="sr-only">{detail}</span>
      {silent && seconds >= QUIET_SECONDS && (
        <span className="basis-full" data-agent-silent="">Nothing from {name} yet. If it stays quiet, press Stop and send your message again.</span>
      )}
    </p>
  );
}
