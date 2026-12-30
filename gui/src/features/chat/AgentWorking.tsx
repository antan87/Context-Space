import type { ReactNode } from 'react';
import { harnessLook } from '../../harnesses/catalogue.js';
import { AgentSign } from '../../components/sessions/AgentSign.js';
import { useNow } from './useNow.js';
import { formatElapsed } from '../../lib/time.js';

const QUIET_SECONDS = 60;

/**
 * The agent at work, in one quiet line: its own sign moves, the step running now (or "is working" between steps) and
 * that step's clock. The sentence after it stays for screen readers, as the message box's description. An agent that
 * has shown nothing for a minute may be frozen, so the way out is said then.
 */
export function AgentWorking({ id, agent, name, since, detail, step, waits = false, showName = false, silent = false, about, children }: {
  id: string; agent: string; name: string; detail: string;
  /** When it began. Unknown for a moment when it has just begun. */
  since: number | undefined;
  /** The step running now, in a few words. */
  step?: string;
  /** The words say what it waits for, which lasts, so a screen reader hears them too. Each step would be too much. */
  waits?: boolean;
  /** With several agents in the chat, each line says whose it is. */
  showName?: boolean;
  /** Nothing from the agent has shown since the turn began. */
  silent?: boolean;
  /** More about what it waits for, such as how far the checks are. */
  about?: ReactNode;
  /** The way to the steps. */
  children?: ReactNode;
}) {
  const now = useNow();
  const seconds = since === undefined ? 0 : Math.max(0, Math.floor((now - since) / 1000));
  return (
    <div className="relative flex min-h-6 items-center gap-3 text-xs text-muted-foreground" data-agent-working="">
      <p id={id} role="status" className="min-w-0 flex-1">
        <span className="flex items-center gap-2">
          <span className="agent-working-sign" data-motion={harnessLook(agent)?.working ?? 'breathe'}><AgentSign agent={agent} /></span>
          {step ? <>
            <span className="min-w-0 truncate font-medium text-foreground" aria-hidden="true" title={step} data-agent-working-step="">{showName && `${name} · `}{step}</span>
            <span className="sr-only">{name} is working{waits && `. ${step}`}</span>
          </> : <>
            <span className="agent-working-words truncate font-medium">{name} is working</span>
            <span className="agent-working-dots -ml-2 shrink-0" aria-hidden="true" />
          </>}
          {about}
          <span className="shrink-0 tabular-nums" aria-hidden="true" data-agent-working-elapsed="">{formatElapsed(seconds)}</span>
        </span>
        <span className="sr-only">{detail}</span>
        {silent && seconds >= QUIET_SECONDS && (
          <span className="block" data-agent-silent="">Nothing from {name} yet. If it stays quiet, press Stop and send your message again.</span>
        )}
      </p>
      {children}
    </div>
  );
}
