import { useLayoutEffect, useRef, useState } from 'react';
import { ChevronUp } from 'lucide-react';
import { Popover, PopoverPopup, PopoverTrigger } from '../../design/index.js';
import { PrepareRepoDialog } from './PrepareRepoDialog.js';
import { RepositoriesList, RepositoryIdentity } from './RepositoriesList.js';
import type { RepoWorktreeGroup } from './types.js';

export function FooterRepositories({ workspace, groups, warning, readonly }: {
  workspace: string;
  groups: RepoWorktreeGroup[];
  warning?: string;
  readonly: boolean;
}) {
  const available = useRef<HTMLDivElement>(null);
  const measure = useRef<HTMLSpanElement>(null);
  const [fits, setFits] = useState(false);
  const [preparingRepo, setPreparingRepo] = useState<string | null>(null);
  useLayoutEffect(() => {
    const container = available.current;
    const full = measure.current;
    if (!container || !full) return;
    const update = () => setFits(full.getBoundingClientRect().width <= container.getBoundingClientRect().width);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(container);
    observer.observe(full);
    return () => observer.disconnect();
  }, [groups.length]);

  if (!groups.length) return <span className="shrink-0">No repos</span>;
  const labels = groups.map(group => <span key={group.repoName}><RepositoryIdentity group={group} /></span>);
  const indicator = warning && <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-warning-foreground" />;
  const triggerClass = 'ml-auto flex min-h-6 max-w-full items-center gap-1.5 whitespace-nowrap rounded px-1 hover:bg-accent';
  return (
    <div ref={available} className="relative min-w-0 flex-1">
      <div aria-hidden="true" className="pointer-events-none invisible absolute inset-0 overflow-hidden">
        <span ref={measure} className="inline-flex w-max items-center gap-1.5 whitespace-nowrap px-1">
          {indicator}<span className="flex items-center gap-3">{labels}</span><ChevronUp size={12} />
        </span>
      </div>
      <Popover>
        <PopoverTrigger className={triggerClass} aria-label="Show repos" aria-description={warning}>
          {indicator}
          {fits
            ? <span className="flex items-center gap-3" data-testid="footer-repo-identities">{labels}</span>
            : <span>{groups.length} {groups.length === 1 ? 'repo' : 'repos'}</span>}
          <ChevronUp size={12} className="shrink-0" />
        </PopoverTrigger>
        <PopoverPopup side="top" align="end" className="w-[min(34rem,calc(100vw-1.5rem))]">
          <RepositoriesList groups={groups} onPrepare={readonly ? undefined : setPreparingRepo} />
          <PrepareRepoDialog wsId={workspace} repoName={preparingRepo} onClose={() => setPreparingRepo(null)} />
        </PopoverPopup>
      </Popover>
    </div>
  );
}
