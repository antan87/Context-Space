import type { ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';
import { isLeftRunning } from '../../../../src/agent/conversation-types.js';
import type { StepWait } from '../../../../src/shared/step-wait.js';
import { leftWaiting, stillAtWork, summarizeWork, workCount, type TurnWork } from './chatWork.js';
import { RunningSign } from './RunningSign.js';
import { useNow } from './useNow.js';
import { formatElapsed } from '../../lib/time.js';

/** Opens a turn's steps beside the chat, or closes them again. The whole line it sits in can be pressed. */
export function StepsButton({ turn, open, onToggle }: { turn: TurnWork; open: boolean; onToggle: () => void }) {
  return (
    <button type="button" aria-expanded={open} onClick={onToggle}
      className="inline-flex min-h-6 shrink-0 items-center gap-1 rounded-sm text-xs text-muted-foreground after:absolute after:-inset-x-2 after:inset-y-0 after:rounded-md hover:text-foreground hover:after:bg-foreground/5 focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-ring aria-expanded:after:bg-foreground/5">
      {workCount(turn)}
      <ChevronRight className="size-3.5" aria-hidden="true" />
    </button>
  );
}

function Elapsed({ since }: { since: number }) {
  const now = useNow();
  return <span className="shrink-0 tabular-nums" aria-hidden="true">{formatElapsed(Math.max(0, Math.floor((now - since) / 1000)))}</span>;
}

/** A finished turn's work in one quiet line. What it ran, and what failed on the way, is in the steps beside the chat. */
export function StepsLine({ turn, name, open, onToggle, renderChecks }: {
  turn: TurnWork; name?: string; open: boolean; onToggle: () => void; renderChecks?: (wait: StepWait) => ReactNode;
}) {
  const waiting = leftWaiting(turn);
  const busy = waiting?.words ?? stillAtWork(turn);
  const did = busy ?? (turn.seconds !== undefined ? `Worked for ${formatElapsed(turn.seconds)}` : summarizeWork(turn.steps) || 'Worked');
  const statusRole = turn.helpers.length > 0 || turn.steps.some(({ background }) => background) ? 'status' : undefined;
  return (
    <div className="relative flex items-center gap-3 text-xs text-muted-foreground" data-steps-line="">
      {(turn.helpers.some(({ status }) => status === 'running') || turn.steps.some(isLeftRunning)) && <RunningSign className="-mr-1" />}
      {/* Helpers and commands can go on after the answer, so what this says can still change. */}
      {waiting ? (
        <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2">
          <span role={statusRole} className="min-w-0 truncate">{name && `${name} · `}{did}</span>
          {waiting.wait.ci && renderChecks?.(waiting.wait)}
          {waiting.startedAt !== undefined && <Elapsed since={waiting.startedAt} />}
        </span>
      ) : (
        <span role={statusRole} className="min-w-0 flex-1 truncate">{name && `${name} · `}{did}</span>
      )}
      <StepsButton turn={turn} open={open} onToggle={onToggle} />
    </div>
  );
}
