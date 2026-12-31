import { Link } from 'react-router-dom';
import { Check, ChevronRight } from 'lucide-react';
import { Skeleton } from '../../design/index.js';
import { whoName } from '../plan/planView.js';
import { summarizeNeeds, type useNeedsYou } from './needsYou.js';
import { agoText } from '../../lib/time.js';

/*
 * Home no longer lists every open question with an answer box (owner, 18 Dec: "i hate the questions on the
 * overview"). Each workspace card says how many wait; they are answered in their own workspace, beside the chat.
 */

const CLOSE_WORDS: Record<string, string> = { done: 'finished', dropped: 'dropped', later: 'put off', reopened: 'reopened' };

const base = (workspaceId: string) => `/workspaces/${encodeURIComponent(workspaceId)}`;

/** Full-width "Finished lately" card below the Workspaces grid. */
export function FinishedLatelyOverview({ query, titles }: {
  query: ReturnType<typeof useNeedsYou>;
  titles: Readonly<Record<string, string>>;
}) {
  const { closed } = summarizeNeeds(query.data?.workspaces ?? []);
  const title = (workspaceId: string) => titles[workspaceId] ?? workspaceId;

  return (
    <section aria-labelledby="ai-closed-heading" className="min-w-0 space-y-2 rounded-card border border-border bg-card px-4 py-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="ai-closed-heading" className="text-base font-semibold text-foreground">Finished lately</h2>
        {closed.length > 0 && (
          <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
            Last {closed.length} completed {closed.length === 1 ? 'item' : 'items'}
          </span>
        )}
      </div>
      {query.isPending ? (
        <div role="status" aria-label="Loading finished work"><Skeleton className="h-10" /></div>
      ) : closed.length > 0 ? (
        <ul className="divide-y divide-border">
          {closed.map((entry) => (
            <li key={`${entry.workspaceId}-${entry.id}-${entry.at}`}>
              <Link
                to={`${base(entry.workspaceId)}/board`}
                className="group flex items-center gap-2.5 rounded-lg px-2 py-2 transition-colors hover:bg-accent/50 focus-visible:outline-2 focus-visible:outline-ring"
              >
                <Check aria-hidden="true" className="mt-0.5 size-4 shrink-0 self-start text-[var(--state-done)]" />
                <span className="min-w-0 flex-1 text-sm [overflow-wrap:anywhere]">
                  <span className="font-medium text-foreground">{whoName(entry.by)}</span> {CLOSE_WORDS[entry.action] ?? entry.action} &ldquo;{entry.title}&rdquo;
                  {entry.note && <span className="text-muted-foreground">: {entry.note}</span>}
                  <span className="mt-0.5 block text-xs text-muted-foreground">
                    {title(entry.workspaceId)}{agoText(entry.at) ? ` · ${agoText(entry.at)}` : ''}
                  </span>
                </span>
                <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-muted-foreground transition-colors group-hover:text-foreground" />
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted-foreground">{query.isError ? 'Could not read the finished work.' : 'Nothing finished lately.'}</p>
      )}
    </section>
  );
}
