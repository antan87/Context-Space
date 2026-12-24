import { repoName } from '../../lib/status.js';
import type { Feature } from '../../types.js';

/** The known repositories the workspace does not have yet, neither as itself nor as its own copy of one. */
export function reposToAdd<T extends { name: string; path: string }>(repos: readonly T[], workspace: Pick<Feature, 'repos' | 'originalRepos'>): T[] {
  const names = new Set(workspace.repos.map((path) => repoName(path)));
  const paths = new Set([...workspace.repos, ...(workspace.originalRepos ?? [])]);
  return repos.filter(({ name, path }) => !paths.has(path) && !names.has(name));
}
