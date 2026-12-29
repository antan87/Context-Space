import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef } from 'react';
import { apiFetch } from '../../lib/api/client.js';
import { readWhileShown } from '../../lib/api/hiddenQuery.js';
import { markWorkspaceData } from '../../lib/api/workspaceDataMark.js';
import type { RepoChangeListing } from '../../types.js';
import { summarizeChanges } from '../../lib/content/changeSummary.js';

const POLL_MS = 10_000;

export const repoChangesKey = (workspace: string) => ['repo-changes', workspace] as const;

/** The listing, and the token that lets the server answer "unchanged" to the next read. */
interface Listing { repos: RepoChangeListing[]; token: string | null }
const reposOf = (listing: Listing) => listing.repos;

/**
 * The uncommitted work of a workspace, shared by everything outside Review that shows it: the Board's Code button, the card in
 * the commits row, the header, the Overview and the progress details. It sends the token it was last given, so an idle workspace
 * downloads nothing. It polls only while the page is visible (react-query stops in a hidden tab), and `paused` stops it while the
 * Code window is open: that section polls itself.
 */
export function useRepoChanges(workspace: string, options: { enabled: boolean; paused: boolean; retry?: false }) {
  const client = useQueryClient();
  const key = repoChangesKey(workspace);
  const query = useQuery({
    queryKey: key,
    enabled: options.enabled,
    ...readWhileShown(options.enabled),
    refetchInterval: options.enabled && !options.paused ? POLL_MS : false,
    retry: options.retry,
    select: reposOf,
    queryFn: async ({ signal }): Promise<Listing> => {
      const previous = client.getQueryData<Listing>(key);
      const known = previous?.token ? `?known=${encodeURIComponent(previous.token)}` : '';
      const response = await apiFetch<{ changes?: RepoChangeListing[]; unchanged?: boolean; token?: string }>(`/api/workspace/${encodeURIComponent(workspace)}/changes${known}`, { signal });
      markWorkspaceData(workspace, 'changes', signal);
      if (response.unchanged && previous) return previous;
      if (!Array.isArray(response.changes)) throw new Error('Could not read the repos’ changes');
      return { repos: response.changes, token: response.token ?? null };
    },
  });
  // The Code window may have committed or reverted something while this rested: look again the moment it closes. Everything that
  // shows the changes notices at the same time, so join the read that has just started instead of replacing it.
  const wasPaused = useRef(options.paused);
  const { refetch } = query;
  useEffect(() => {
    if (wasPaused.current && !options.paused && options.enabled) void refetch({ cancelRefetch: false });
    wasPaused.current = options.paused;
  }, [options.paused, options.enabled, refetch]);
  const summary = useMemo(() => summarizeChanges(query.data), [query.data]);
  return { repos: query.data, summary, query };
}
