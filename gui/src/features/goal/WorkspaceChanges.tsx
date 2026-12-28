import { useLocation } from 'react-router-dom';
import { FileDiff } from 'lucide-react';
import { Button } from '../../design/index.js';
import { newsCounts, newsEntries, newsHeading, useMarkNewsSeen, useWhatsNew } from '../plan/whatsNew.js';
import { openCodeWindow } from '../workspace-shell/openRequests.js';

/** The same reader and snapshot as the Board. Acknowledging a road change would approve it instead. */
export function WorkspaceChanges({ workspace }: { workspace: string }) {
  const { key } = useLocation();
  const news = useWhatsNew(workspace);
  const mark = useMarkNewsSeen(workspace);
  const report = news.data;
  const counts = report ? newsCounts(report) : [];
  const lines = report ? newsEntries(report)
    .filter(line => !report.empty || line.group === 'Not read')
    .sort((a, b) => (Date.parse(b.at ?? '') || 0) - (Date.parse(a.at ?? '') || 0))
    .map((line, index) => <li key={index} className="py-1">{line.text}</li>) : [];
  return (
    <section className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold">Workspace changes</h3>
        <div className="flex items-center gap-1">
          <Button size="sm" variant="outline" onClick={event => openCodeWindow(workspace, { opener: event.currentTarget, locationKey: key })}>
            <FileDiff aria-hidden /> Open review
          </Button>
          {report && !report.empty && <Button size="sm" variant="ghost" disabled={mark.isPending || news.isError}
            onClick={() => mark.mutate(report)}>Mark seen</Button>}
        </div>
      </div>
      {news.isPending && <p role="status">Loading changes…</p>}
      {news.isError && <p role="alert">Could not refresh changes. <Button variant="outline" size="xs" onClick={() => void news.refetch()}>Retry</Button></p>}
      {mark.isError && <p role="alert" className="text-destructive">Could not mark changes seen. {mark.error.message}</p>}
      {report && <p role="status" className="text-xs text-muted-foreground">
        {newsHeading(report)} · {report.empty || !counts.length ? 'No new changes' : counts.join(', ')}
      </p>}
      {lines.length > 0 && <ul className="divide-y border-t">{lines.slice(0, 3)}</ul>}
      {lines.length > 3 && <details>
        <summary className="min-h-6 cursor-pointer text-xs font-medium text-primary">More changes ({lines.length - 3})</summary>
        <ul className="divide-y">{lines.slice(3)}</ul>
      </details>}
    </section>
  );
}
