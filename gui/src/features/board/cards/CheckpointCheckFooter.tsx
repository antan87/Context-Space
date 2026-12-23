import { useContext } from 'react';
import { ShieldCheck } from 'lucide-react';
import { cn } from '../../../lib/utils.js';
import { BoardActionsContext } from '../boardActions.js';
import type { CheckpointData } from '../boardLayout.js';

export function CheckpointCheckFooter({ data, cpKey }: { data: CheckpointData; cpKey: string }) {
  const actions = useContext(BoardActionsContext);
  const isBusy = Boolean(cpKey && actions?.busyStepKeys?.has(cpKey));
  const checkError = cpKey ? actions?.stepErrors?.[cpKey] : undefined;
  const statusText = checkError ?? (data.proof?.canProgress
    ? (data.proof.lastVerificationSha ? `Check passed on ${data.proof.lastVerificationSha.slice(0, 7)}` : 'Check passed')
    : data.proof ? 'Check failed' : 'Check configured');
  return (
    <footer className="mt-auto flex items-center justify-between gap-2 border-t border-border/60 bg-muted/20 px-3 py-1.5">
      <span
        className={cn('truncate text-[13.5px] leading-[18px]', checkError ? 'text-destructive font-medium' : 'text-muted-foreground')}
        role={checkError ? 'alert' : undefined}
        title={checkError ?? (typeof data.check === 'string' ? data.check : undefined)}
      >
        {statusText}
      </span>
      <button
        type="button"
        data-testid={`run-check-${cpKey}`}
        disabled={!actions?.runCheck || isBusy || Boolean(actions?.readOnly)}
        onClick={(e) => {
          e.stopPropagation();
          if (actions?.runCheck && cpKey && !isBusy) {
            void actions.runCheck(cpKey);
          }
        }}
        className={cn(
          'nodrag nopan inline-flex min-h-6 items-center gap-1 rounded border border-border/80 bg-background px-2 py-0.5 text-[13.5px] leading-4 font-medium text-foreground hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 transition-colors',
          !isBusy && actions?.runCheck && 'cursor-pointer'
        )}
      >
        <ShieldCheck className="size-3.5" />
        <span>{isBusy ? 'Checking…' : 'Run check'}</span>
      </button>
    </footer>
  );
}
