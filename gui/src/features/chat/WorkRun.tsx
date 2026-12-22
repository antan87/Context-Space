import { useId, type ReactNode } from 'react';
import { Check, ChevronRight, CircleDashed, CircleStop, CircleX, LoaderCircle } from 'lucide-react';
import type { ConversationActivity } from '../../../../src/agent/conversation-types.js';
import { currentStep, summarizeWork } from './chatWork.js';

const statusLabel = { pending: 'Queued', in_progress: 'Running', completed: 'Done', failed: 'Failed', stopped: 'Stopped' };

/** A step's status as a small sign: named for screen readers and in its tooltip, never a word on screen. */
function StatusSign({ status }: { status: ConversationActivity['status'] }) {
  const label = statusLabel[status];
  const sign = {
    pending: <CircleDashed className="size-3.5" />,
    in_progress: <LoaderCircle className="size-3.5 motion-safe:animate-spin" />,
    completed: <Check className="size-3.5" />,
    failed: <CircleX className="size-3.5 text-destructive" />,
    stopped: <CircleStop className="size-3.5" />,
  }[status];
  return <span role="img" aria-label={label} title={label} data-step-status={status} className="inline-flex shrink-0 items-center">{sign}</span>;
}

/**
 * A run of tool calls as one quiet line: what it did ("Read 6 files, ran 2 commands"), or the step
 * running now. It opens on request. A failed step stays in view even while the run is folded.
 */
export function WorkRun({ steps, open, onToggle, arrive = false, children }: {
  steps: ConversationActivity[];
  open: boolean;
  onToggle: () => void;
  arrive?: boolean;
  /** What the work made, such as pictures: in view even while the run is folded. */
  children?: ReactNode;
}) {
  const listId = useId();
  const current = currentStep(steps);
  const failed = steps.filter((step) => step.status === 'failed');
  return (
    <div className={`text-xs text-muted-foreground ${arrive ? 'motion-safe:animate-rise' : ''}`} data-work-run="">
      <button type="button" aria-expanded={open} aria-controls={open ? listId : undefined} onClick={onToggle}
        className="-mx-1 inline-flex max-w-full items-start gap-1 rounded-sm px-1 py-0.5 text-left hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
        <ChevronRight className={`mt-px size-3.5 shrink-0 transition-transform ${open ? 'rotate-90' : ''}`} aria-hidden />
        <span className="min-w-0 break-words">
          {!current ? summarizeWork(steps) : current.queued
            ? <span className="text-foreground"><CircleDashed className="mr-1 inline size-3 align-[-2px]" aria-hidden />Queued: {current.step.title || 'Agent activity'}</span>
            : <span className="text-foreground"><LoaderCircle className="mr-1 inline size-3 align-[-2px] motion-safe:animate-spin" aria-hidden />{current.step.title || 'Working'}…</span>}
          {failed.length > 0 && <span className="text-destructive">{current || summarizeWork(steps) ? ' · ' : ''}{failed.length} failed</span>}
        </span>
      </button>
      {open ? (
        <ul id={listId} className="mt-1 space-y-1.5 border-l border-border pl-3">
          {steps.map((step) => (
            <li key={step.id}>
              <span className="flex items-start gap-2">
                <span className="mt-px"><StatusSign status={step.status} /></span>
                <span className="min-w-0">
                  <span className={`block break-words ${step.status === 'failed' ? 'text-destructive' : 'text-foreground'}`}>{step.title || 'Agent activity'}</span>
                  {step.paths.length > 0 && <span className="block break-all font-mono">{step.paths.join(' · ')}</span>}
                </span>
              </span>
            </li>
          ))}
        </ul>
      ) : failed.length > 0 && (
        <ul className="mt-1 space-y-1 pl-4">
          {failed.map((step) => (
            <li key={step.id} className="flex items-start gap-2 break-words text-destructive">
              <span className="mt-px"><StatusSign status="failed" /></span>{step.title || 'Agent activity'}
            </li>
          ))}
        </ul>
      )}
      {children}
    </div>
  );
}
