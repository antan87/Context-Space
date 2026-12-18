import { useId } from 'react';
import { ChevronRight } from 'lucide-react';
import type { ConversationActivity } from '../../../../src/agent/conversation-types.js';
import { summarizeWork } from './chatWork.js';

const statusLabel = { pending: 'Queued', in_progress: 'Running', completed: 'Done', failed: 'Failed', stopped: 'Stopped' };

/**
 * A run of tool calls as one quiet line: what it did ("Read 6 files, ran 2 commands"), or the step
 * running now. It opens on request. A failed step stays in view even while the run is folded.
 */
export function WorkRun({ steps, open, onToggle }: { steps: ConversationActivity[]; open: boolean; onToggle: () => void }) {
  const listId = useId();
  const running = steps.findLast((step) => step.status === 'in_progress' || step.status === 'pending');
  const failed = steps.filter((step) => step.status === 'failed');
  const stopped = steps.some((step) => step.status === 'stopped');
  return (
    <div className="text-xs text-muted-foreground" data-work-run="">
      <button type="button" aria-expanded={open} aria-controls={open ? listId : undefined} onClick={onToggle}
        className="-mx-1 inline-flex max-w-full items-start gap-1 rounded-sm px-1 py-0.5 text-left hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
        <ChevronRight className={`mt-px size-3.5 shrink-0 transition-transform ${open ? 'rotate-90' : ''}`} aria-hidden />
        <span className="min-w-0 break-words">
          {running ? <span className="text-foreground">{running.title || 'Working'}…</span> : summarizeWork(steps)}
          {!running && stopped && ' · Stopped'}
          {failed.length > 0 && <span className="text-destructive"> · {failed.length} failed</span>}
        </span>
      </button>
      {open ? (
        <ul id={listId} className="mt-1 space-y-1.5 border-l border-border pl-3">
          {steps.map((step) => (
            <li key={step.id}>
              <span className="flex flex-wrap items-baseline justify-between gap-x-3">
                <span className="min-w-0 break-words text-foreground">{step.title || 'Agent activity'}</span>
                <span className={step.status === 'failed' ? 'text-destructive' : undefined}>{statusLabel[step.status]}</span>
              </span>
              {step.paths.length > 0 && <span className="block break-all font-mono">{step.paths.join(' · ')}</span>}
            </li>
          ))}
        </ul>
      ) : failed.length > 0 && (
        <ul className="mt-1 space-y-1 pl-5">
          {failed.map((step) => <li key={step.id} className="break-words text-destructive">Failed: {step.title || 'Agent activity'}</li>)}
        </ul>
      )}
    </div>
  );
}
