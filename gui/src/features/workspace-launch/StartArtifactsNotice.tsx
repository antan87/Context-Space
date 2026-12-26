import { useEffect, useSyncExternalStore } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Check, CircleAlert } from 'lucide-react';
import { Button } from '../../design/index.js';
import { cn } from '../../lib/utils.js';
import { resumeStartArtifacts, startArtifactsStore } from './startArtifactsStore.js';
import type { StartArtifactsJob } from './startArtifacts.js';

function JobNotice({ job, title, card }: { job: StartArtifactsJob; title?: string; card: boolean }) {
  const failed = job.items.filter((item) => item.state === 'failed');
  const added = job.items.filter((item) => item.state === 'added').length;
  const total = job.items.length;
  const done = !job.running && !failed.length && !job.noteError;

  const where = title ? ` to ${title}` : '';
  const text = job.running ? `Adding artifacts${where}: ${added} of ${total}`
    : done ? `${total} ${total === 1 ? 'artifact' : 'artifacts'} added${where}`
      : failed.length ? `${failed.length} of ${total} artifacts could not be added${where}`
        : `The AI could not be told about the artifacts${title ? ` of ${title}` : ''}`;
  return (
    <div role={done || job.running ? 'status' : 'alert'} className={cn('relative flex shrink-0 animate-rise flex-wrap items-center gap-x-2 gap-y-1 overflow-hidden border-[var(--divider)] bg-card px-4 py-1.5 text-xs', card ? 'mb-4 rounded-lg border' : 'border-b')}>
      {done && <Check size={14} aria-hidden="true" className="shrink-0 animate-rise text-[var(--state-done)]" />}
      {!done && !job.running && <CircleAlert size={14} aria-hidden="true" className="shrink-0 text-destructive" />}
      <div className="min-w-0 flex-1">
        <p className={done || job.running ? 'text-muted-foreground' : 'font-medium'}>{text}</p>
        {!job.running && failed.map(({ artifact, error }) => <p key={artifact.id} className="wrap-anywhere text-muted-foreground">{artifact.name}: {error}</p>)}
        {!job.running && job.noteError && <p className="wrap-anywhere text-muted-foreground">{job.noteError}</p>}
      </div>
      {!job.running && !done && <>
        <Button size="sm" variant="outline" onClick={() => void startArtifactsStore.retry(job.workspaceId)}>Try again</Button>
        <Button size="sm" variant="ghost" onClick={() => startArtifactsStore.dismiss(job.workspaceId)}>Continue without</Button>
      </>}
      {job.running && <span aria-hidden="true" className="absolute inset-x-0 bottom-0 h-0.5 origin-left bg-primary transition-transform duration-300 ease-out motion-reduce:transition-none"
        style={{ transform: `scaleX(${(added + 0.3) / (total + 1)})` }} />}
    </div>
  );
}

/** How the artifacts of a new workspace are getting on. Progress shows in that workspace; a failure shows everywhere. */
export function StartArtifactsNotice({ workspace, titleOf, card }: { workspace: string | null; titleOf: (workspaceId: string) => string; /** On a page with room around it. */ card: boolean }) {
  const jobs = useSyncExternalStore(startArtifactsStore.subscribe, startArtifactsStore.snapshot, startArtifactsStore.snapshot);
  const queryClient = useQueryClient();
  useEffect(() => { void resumeStartArtifacts(queryClient); }, [queryClient]);
  // What the browser could not save lives only in this page, so closing it now would lose it.
  const unfinished = jobs.some((job) => !job.kept && (job.running || job.noteError || job.items.some((item) => item.state === 'failed')));
  useEffect(() => {
    if (!unfinished) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [unfinished]);

  return jobs.filter((job) => (job.workspaceId === workspace && !job.creating) || (!job.running && (job.noteError || job.items.some((item) => item.state === 'failed'))))
    .map((job) => <JobNotice key={job.workspaceId} job={job} card={card} title={job.workspaceId === workspace ? undefined : titleOf(job.workspaceId)} />);
}
