import { RunningRing } from '../../components/icons/RunningRing.js';
import { cn } from '../../lib/utils.js';

/** Says that something is at work, or how many are, without the word: that is in its tooltip and for screen readers. */
export function RunningSign({ count, className }: { count?: number; className?: string }) {
  const label = count === undefined ? 'Running' : `${count} running`;
  return (
    <span role="img" aria-label={label} title={label} className={cn('inline-flex shrink-0 items-center gap-1 align-[-0.15em]', className)}>
      <RunningRing size={14} />{count}
    </span>
  );
}

/** A chat's state in a row of a list. Running is a sign; what waits for the person is said in words. */
export function ChatStatus({ status }: { status: string | undefined }) {
  return status === 'Running' ? <RunningSign /> : status;
}
