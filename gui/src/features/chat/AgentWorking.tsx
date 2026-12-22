import type { ReactNode } from 'react';
import { HarnessIcon } from '../../components/icons/HarnessIcon.js';
import { formatElapsed } from './chatWork.js';
import { useNow } from './useNow.js';

/**
 * The agent at work, in one quiet line: its own sign moves, the step running now (or "is working" between steps) and
 * that step's clock. The sentence after it stays for screen readers, as the message box's description.
 */
export function AgentWorking({ id, agent, name, since, detail, step, showName = false, children }: {
  id: string; agent: string; name: string; since: number; detail: string;
  /** The step running now, in a few words. */
  step?: string;
  /** With several agents in the chat, each line says whose it is. */
  showName?: boolean;
  /** The way to the steps. */
  children?: ReactNode;
}) {
  const now = useNow();
  const seconds = Math.max(0, Math.floor((now - since) / 1000));
  return (
    <div className="relative flex items-center gap-3 text-xs text-muted-foreground" data-agent-working="">
      <p id={id} role="status" className="flex min-w-0 flex-1 items-center gap-2">
        <span className="agent-working-sign" data-agent={agent}><HarnessIcon harness={agent} className="size-3.5" /></span>
        {step ? <>
          <span className="min-w-0 truncate font-medium text-foreground" aria-hidden="true" title={step} data-agent-working-step="">{showName && `${name} · `}{step}</span>
          <span className="sr-only">{name} is working</span>
        </> : <>
          <span className="agent-working-words font-medium">{name} is working</span>
          <span className="agent-working-dots -ml-2" aria-hidden="true" />
        </>}
        <span className="shrink-0 tabular-nums" aria-hidden="true" data-agent-working-elapsed="">{formatElapsed(seconds)}</span>
        <span className="sr-only">{detail}</span>
      </p>
      {children}
    </div>
  );
}
