/**
 * What the Board says when some of its data is missing: still loading, could not be read, or nothing there yet.
 */

import type { ReactNode } from 'react';
import { Kanban, RefreshCw } from 'lucide-react';
import { Button, Empty, EmptyDescription, EmptyHeader, EmptyMedia, Spinner } from '../../design/index.js';
import { cn } from '../../lib/utils.js';

/** One part of the data that could not be read; the rest of the board still shows. */
function SourceProblem({ what, error, onRetry }: { what: string; error: unknown; onRetry: () => void }) {
  return <div role="alert" className="flex flex-wrap items-center gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-1.5 text-xs text-destructive-foreground">
    <span className="min-w-0 flex-1 break-words">{what} could not be read: {error instanceof Error ? error.message : 'unknown error'}</span>
    <Button size="xs" variant="outline" onClick={onRetry}><RefreshCw />Retry</Button>
  </div>;
}

interface BoardPart {
  what: string;
  loading: boolean;
  failed: boolean;
  query: { error: unknown; refetch: () => unknown };
}

/**
 * `besideIcons`: the pane's own icons stand over the right end of the line while there is nothing else on the Board. `quiet`: only what
 * failed is said, for a view that shows nothing of what is still loading and would only be pushed down.
 */
export function BoardNotices({ parts, hasAreas, besideIcons, quiet }: { parts: BoardPart[]; hasAreas: boolean; besideIcons: boolean; quiet: boolean }) {
  const loading = quiet ? [] : parts.filter((part) => part.loading);
  const problems = parts.filter((part) => part.failed);
  if (problems.length === 0 && !(loading.length > 0 && hasAreas)) return null;
  return (
    <div className={cn('shrink-0 space-y-1.5 border-b border-border/60 px-4 py-2', !hasAreas && besideIcons && 'pr-24')}>
      {problems.map((part) => (
        <SourceProblem key={part.what} what={part.what} error={part.query.error} onRetry={() => void part.query.refetch()} />
      ))}
      {loading.length > 0 && (
        <p role="status" className="text-xs text-muted-foreground">
          Still loading: {loading.map((part) => part.what.replace(/^The /, '')).join(', ')}
        </p>
      )}
    </div>
  );
}

/** The Board before its first Area. `children` is the way to add something. When a part failed, the notice above says so instead. */
export function EmptyBoard({ loading, failed, children }: { loading: boolean; failed: boolean; children: ReactNode }) {
  if (loading) {
    return (
      <div role="status" className="flex flex-1 items-center justify-center gap-2 text-sm text-muted-foreground">
        <Spinner role="presentation" aria-hidden="true" className="size-4" />Loading the board
      </div>
    );
  }
  if (failed) return null;
  return (
    <Empty>
      <EmptyHeader>
        <EmptyMedia variant="icon"><Kanban aria-hidden="true" /></EmptyMedia>
        <EmptyDescription>Nothing on the board yet. The plan, documents and commits of this workspace appear here, and so do the notes and files you and the AI add.</EmptyDescription>
      </EmptyHeader>
      <div className="mt-2">
        {children}
      </div>
    </Empty>
  );
}
