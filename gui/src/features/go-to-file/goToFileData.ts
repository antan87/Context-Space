import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQueries, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { apiFetch } from '../../lib/api/client.js';
import {
  pullRequestKey,
  pullRequestQuery,
  pullRequestsKey,
  usePullRequests,
  type PullRequestList,
  type PullRequestView,
} from '../pulls/pullRequests.js';
import {
  fileKeyOf,
  MAX_FACTS_PER_CALL,
  type GoToFileEntry,
  type GoToFileFact,
  type GoToFileFactsResponse,
  type GoToFileListResponse,
  type GoToFilePrMeta,
} from './goToFileModel.js';

export const FACTS_DEBOUNCE_MS = 150;

export const goToFileListKey = (workspaceId: string) => ['go-to-file', workspaceId] as const;
export const goToFileFactKey = (workspaceId: string, repo: string, filePath: string) =>
  ['go-to-file-fact', workspaceId, repo, filePath] as const;

/**
 * Loads the workspace's repository file list on demand (when the dialog first opens),
 * cached per workspace for 60 s with no automatic retries.
 */
export function useGoToFileList(workspaceId: string, enabled: boolean) {
  return useQuery({
    queryKey: goToFileListKey(workspaceId),
    queryFn: ({ signal }) =>
      apiFetch<GoToFileListResponse>(
        `/api/workspace/${encodeURIComponent(workspaceId)}/go-to-file`,
        { signal },
      ),
    enabled: enabled && workspaceId.length > 0,
    staleTime: 60_000,
    retry: false,
    refetchOnWindowFocus: false,
  });
}

export interface CachedPrData {
  metaByKey: Map<string, GoToFilePrMeta>;
  openPrKeys: Set<string>;
  openPrFiles: GoToFileEntry[];
}

/**
 * Reads already-cached open pull requests for a workspace without ever starting a network fetch.
 */
export function readCachedPrData(queryClient: QueryClient, workspaceId: string): CachedPrData {
  const metaByKey = new Map<string, GoToFilePrMeta>();
  const openPrKeys = new Set<string>();
  const openPrFiles: GoToFileEntry[] = [];

  if (!workspaceId) return { metaByKey, openPrKeys, openPrFiles };

  const views: PullRequestView[] = [];
  const seenPr = new Set<string>();

  const list = queryClient.getQueryData<PullRequestList>(pullRequestsKey(workspaceId));
  const listState = new Map((list?.pullRequests ?? []).map((item) => [`${item.repo}#${item.number}`, item.state]));
  const listSeen = new Map((list?.seen ?? []).map((s) => [s.repo, { at: Date.parse(s.at), whole: s.whole }]));
  // Whichever GitHub answered last says whether a pull request is open: its repository's list (which also drops one no
  // longer on this branch) or the PR's own detail (which sees a reopen before the list does). Only a whole list drops
  // one it does not have; a repository whose list GitHub has not answered (still asking, or its branch unread) says nothing.
  const isOpen = (pr: PullRequestView): boolean => {
    const seen = listSeen.get(pr.repo);
    const listed = listState.get(`${pr.repo}#${pr.number}`);
    if (!seen || seen.at < Date.parse(pr.at) || (listed === undefined && !seen.whole)) return pr.state === 'OPEN';
    return listed === 'OPEN';
  };
  const add = (pr: PullRequestView | undefined) => {
    if (!pr || !isOpen(pr)) return;
    const id = `${pr.repo}#${pr.number}`;
    if (seenPr.has(id)) return;
    seenPr.add(id);
    views.push(pr);
  };
  // The list's order first, then details the list does not have yet.
  for (const item of list?.pullRequests ?? []) add(queryClient.getQueryData<PullRequestView>(pullRequestKey(workspaceId, item.repo, item.number)));
  for (const [key, data] of queryClient.getQueriesData<PullRequestView>({ queryKey: pullRequestsKey(workspaceId) })) {
    if (key.length === 4) add(data);
  }

  for (const pr of views) {
    const commentsByPath = new Map<string, number>();
    for (const thread of pr.threads) {
      commentsByPath.set(thread.path, (commentsByPath.get(thread.path) ?? 0) + 1);
    }
    for (const file of pr.files) {
      const entry: GoToFileEntry = { repo: pr.repo, path: file.path };
      const key = fileKeyOf(entry);
      if (!openPrKeys.has(key)) {
        openPrKeys.add(key);
        openPrFiles.push(entry);
      }
      if (!metaByKey.has(key)) {
        metaByKey.set(key, {
          number: pr.number,
          additions: file.additions,
          deletions: file.deletions,
          comments: commentsByPath.get(file.path) ?? 0,
        });
      }
    }
  }

  return { metaByKey, openPrKeys, openPrFiles };
}

/** Subscribes to already-cached PR data for this workspace while the dialog is open (never fetches). */
export function useCachedPrData(workspaceId: string, open: boolean): CachedPrData {
  const queryClient = useQueryClient();
  // Opening Go to file reads the work's pull requests too (shared with the Pull requests view, and cached), so each
  // row shows its +/- and comments without visiting that view first. Each repository's open one's detail comes with it.
  const list = usePullRequests(workspaceId, open && Boolean(workspaceId));
  useQueries({
    queries: (list.data?.pullRequests ?? []).filter((p) => p.state === 'OPEN').map((p) => pullRequestQuery(workspaceId, p, open)),
  });
  const [version, setVersion] = useState(0);

  useEffect(() => {
    if (!open || !workspaceId) return undefined;
    return queryClient.getQueryCache().subscribe((event) => {
      // Only new data counts. Observer events (a query re-rendering with its options) would otherwise re-render this,
      // whose own queries re-render, without end.
      if (event.type !== 'added' && event.type !== 'removed' && !(event.type === 'updated' && event.action.type === 'success')) return;
      const key = event.query.queryKey;
      if (key[0] === 'pull-requests' && key[1] === workspaceId) {
        setVersion((v) => v + 1);
      }
    });
  }, [open, queryClient, workspaceId]);

  // Read again on opening, not only when the cache changes: what was cached while it was closed counts too.
  return useMemo(() => {
    void version;
    return open ? readCachedPrData(queryClient, workspaceId) : readCachedPrData(queryClient, '');
  }, [queryClient, workspaceId, version, open]);
}

/**
 * Fetches commit and line-count facts only for viewport-visible rows, grouped by repository,
 * at most 20 paths per request, after a ~150 ms pause in typing/scrolling, storing results
 * individually in React Query's cache so scrolling back never fetches again.
 */
export function useVisibleFileFacts(
  workspaceId: string,
  open: boolean,
  visibleEntries: readonly GoToFileEntry[],
  query: string,
): { getFact: (entry: GoToFileEntry) => GoToFileFact | undefined } {
  const queryClient = useQueryClient();
  const [factsVersion, setFactsVersion] = useState(0);
  const inFlightRef = useRef(new Set<string>());

  // JSON keeps every name whole (Git allows a newline in one).
  const visibleSignature = useMemo(
    () => (visibleEntries.length ? JSON.stringify(visibleEntries.map((e) => [e.repo, e.path])) : ''),
    [visibleEntries],
  );

  useEffect(() => {
    if (!open || !workspaceId || !visibleSignature) return undefined;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      const byRepo = new Map<string, string[]>();
      for (const [repo, filePath] of JSON.parse(visibleSignature) as Array<[string, string]>) {
        const key = fileKeyOf({ repo, path: filePath });
        if (inFlightRef.current.has(key)) continue;
        if (queryClient.getQueryData<GoToFileFact>(goToFileFactKey(workspaceId, repo, filePath)) !== undefined) {
          continue;
        }
        const bucket = byRepo.get(repo);
        if (bucket) bucket.push(filePath);
        else byRepo.set(repo, [filePath]);
      }

      for (const [repo, paths] of byRepo) {
        for (let i = 0; i < paths.length; i += MAX_FACTS_PER_CALL) {
          const chunk = paths.slice(i, i + MAX_FACTS_PER_CALL);
          const keys = chunk.map((filePath) => fileKeyOf({ repo, path: filePath }));
          for (const k of keys) inFlightRef.current.add(k);

          const params = new URLSearchParams({ repo });
          for (const filePath of chunk) params.append('path', filePath);

          void apiFetch<GoToFileFactsResponse>(
            `/api/workspace/${encodeURIComponent(workspaceId)}/go-to-file/facts?${params.toString()}`,
            { signal: controller.signal },
          )
            .then((response) => {
              const returned = new Map<string, GoToFileFact>();
              for (const fact of response.facts ?? []) returned.set(fact.path, fact);
              for (const filePath of chunk) {
                queryClient.setQueryData<GoToFileFact>(
                  goToFileFactKey(workspaceId, repo, filePath),
                  returned.get(filePath) ?? { path: filePath },
                );
              }
              setFactsVersion((v) => v + 1);
            })
            .catch(() => {
              /* Facts are supplementary metadata; rows stay usable without them. */
            })
            .finally(() => {
              for (const k of keys) inFlightRef.current.delete(k);
            });
        }
      }
    }, FACTS_DEBOUNCE_MS);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [open, workspaceId, visibleSignature, query, queryClient]);

  const getFact = useCallback(
    (entry: GoToFileEntry) => {
      void factsVersion;
      return queryClient.getQueryData<GoToFileFact>(goToFileFactKey(workspaceId, entry.repo, entry.path));
    },
    [queryClient, workspaceId, factsVersion],
  );

  return { getFact };
}
