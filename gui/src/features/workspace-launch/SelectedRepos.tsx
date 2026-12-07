import { useRef, type RefObject } from 'react';
import { FolderGit2, X } from 'lucide-react';
import type { RepoInfo } from '../../types.js';

/**
 * The repositories picked so far, as chips that stay in view however long the
 * checklist is. Each can be removed without finding it in the list again, and
 * keyboard focus moves cleanly to a neighbor or fallback control on removal.
 */
export function SelectedRepos({
  repos,
  onRemove,
  fallbackFocusRef,
}: {
  repos: RepoInfo[];
  onRemove: (repo: RepoInfo) => void;
  fallbackFocusRef?: RefObject<HTMLElement | null>;
}) {
  const buttonRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  if (repos.length === 0) return null;
  const counts = new Map<string, number>();
  for (const repo of repos) {
    const key = repo.name.toLowerCase();
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const handleRemove = (repo: RepoInfo, index: number) => {
    const neighbor = repos[index + 1] ?? repos[index - 1];
    onRemove(repo);
    requestAnimationFrame(() => {
      if (neighbor) {
        buttonRefs.current.get(neighbor.path)?.focus();
      } else {
        fallbackFocusRef?.current?.focus();
      }
    });
  };
  return (
    <ul aria-label="Selected repositories" className="mt-2 flex flex-wrap gap-1.5">
      {repos.map((repo, index) => {
        const duplicate = (counts.get(repo.name.toLowerCase()) ?? 0) > 1;
        return (
        <li
          key={repo.path}
          title={repo.path}
          className="inline-flex max-w-full items-center gap-1.5 rounded-full border border-primary/30 bg-primary/5 py-1 pr-1 pl-2.5 text-xs font-medium"
        >
          <FolderGit2 aria-hidden="true" className="size-3.5 shrink-0 text-primary" />
          <span className="truncate">{repo.name}</span>
          <button
            ref={(el) => {
              if (el) buttonRefs.current.set(repo.path, el);
              else buttonRefs.current.delete(repo.path);
            }}
            type="button"
            aria-label={duplicate ? `Remove ${repo.name} (${repo.path})` : `Remove ${repo.name}`}
            onClick={() => handleRemove(repo, index)}
            className="flex size-5 shrink-0 items-center justify-center rounded-full text-muted-foreground outline-none hover:bg-primary/10 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
          >
            <X aria-hidden="true" className="size-3" />
          </button>
        </li>
        );
      })}
    </ul>
  );
}
