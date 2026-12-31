/**
 * Everything the Board draws from: the plan, the documents, the news, the notes, the files, the questions and the work not
 * committed yet, and the Areas built from them.
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { apiFetch } from '../../lib/api/client.js';
import { useWorkGuidance } from '../progress/progressRequests.js';
import { useClockTick } from '../../lib/useClockTick.js';
import { usePageVisible } from '../../lib/usePageVisible.js';
import { useRepoChanges } from '../../lib/requests/useRepoChanges.js';
import { artifactTitle } from '../documents/artifactFiles.js';
import { cleanDocumentCatalog, documentCatalogKey } from '../documents/documentsCatalog.js';
import { recentRepositoryDocuments } from '../documents/repositoryDocuments.js';
import { parseKnowledge } from '../knowledge/knowledgeEntries.js';
import { knowledgeFileKey, useKnowledge } from '../knowledge/useKnowledge.js';
import { focusOf, focusSignature, stableNow } from '../plan/focus.js';
import { usePlanFile } from '../plan/planFile.js';
import { boardNews, useIncomingCommits, useRecentCommits, useWhatsNew } from '../plan/whatsNew.js';
import { useFeedConnected } from '../progress/useScreenFeed.js';
import { useCodeWindowOpen } from '../workspace-shell/openRequests.js';
import { buildBoardAreas } from './areas/build.js';
import { useBoard, useWorkspaceFiles, workspaceFilesKey } from './boardData.js';
import { commitNotesOf } from './commitNotes.js';
import { questionsKey, useQuestions } from './questionsData.js';
import { useRoads } from './roads/roadsRequests.js';

interface BoardSourcesOptions {
  workspaceId: string;
  workspaceName: string | undefined;
  /** The Board is the pane that shows. A hidden one asks for nothing. */
  active: boolean;
  readOnly: boolean;
}

export function useBoardSources({ workspaceId, workspaceName, active, readOnly }: BoardSourcesOptions) {
  const plan = usePlanFile(workspaceId);
  const guidance = useWorkGuidance(workspaceId);
  const news = useWhatsNew(workspaceId);
  // The board draws the recent commits; the news only says which are new, so Got it never takes work off it
  const recent = useRecentCommits(workspaceId);

  const visible = usePageVisible();
  const listening = active && visible;
  useIncomingCommits(workspaceId, { enabled: listening });
  const connected = useFeedConnected(workspaceId, listening);
  const boardQuery = useBoard(workspaceId, { poll: listening && !connected });
  const roadsQuery = useRoads(workspaceId, { active: listening, connected });
  const queryClient = useQueryClient();
  const workspaceFilesQuery = useWorkspaceFiles(workspaceId, { active: listening });
  const repositoryArtifacts = useQuery({
    ...recentRepositoryDocuments(workspaceId, listening),
    refetchOnWindowFocus: false, // useWorkspaceFiles refreshes this listing on native window focus.
  });
  const artifacts = useQuery({
    queryKey: documentCatalogKey(workspaceId),
    queryFn: async ({ signal }) => cleanDocumentCatalog(await apiFetch<unknown>(
      `/api/workspace/${encodeURIComponent(workspaceId)}/documents/catalog`, { signal },
    )),
    enabled: listening,
    staleTime: 60_000,
    refetchOnWindowFocus: false,
    retry: false,
  });
  const artifactCatalog = useMemo(() => artifacts.data?.items.map(item => ({
    ...item, title: artifactTitle(item.path, item.title, [workspaceId, workspaceName]),
  })), [artifacts.data, workspaceId, workspaceName]);
  const questionsQuery = useQuestions(workspaceId, { active: listening });

  const planView = plan.data;
  // The focus and the "5 min ago" are worked out from this, so an idle board lets a claim run out
  const clock = useClockTick();
  // The Areas are built for a time that moves only when the focus does, so a tick leaves them (and the dialogs drawn from them) as they are
  const focusNow = useMemo(() => focusSignature(focusOf(planView, undefined, clock)), [planView, clock]);
  const [built, setBuilt] = useState(() => stableNow(undefined, focusNow, clock));
  if (built.signature !== focusNow) setBuilt(stableNow(built, focusNow, clock));
  const documents = guidance.data?.documents;
  const newsView = news.data;
  const docsNewsSig = newsView
    ? `${newsView.documents.more}:${newsView.documents.items.map((item) => `${item.name}:${item.change}`).join(',')}:${newsView.answers?.more ?? 0}:${newsView.answers?.items.map((item) => `${item.path}:${item.change}:${item.at}`).join(',') ?? ''}`
    : '';
  const prevDocsNewsRef = useRef<{ workspaceId: string; sig: string | null }>({ workspaceId, sig: null });
  useEffect(() => {
    if (!newsView) return;
    const prev = prevDocsNewsRef.current;
    if (prev.workspaceId !== workspaceId || prev.sig === null) {
      prevDocsNewsRef.current = { workspaceId, sig: docsNewsSig };
      return;
    }
    if (docsNewsSig !== prev.sig) {
      prevDocsNewsRef.current = { workspaceId, sig: docsNewsSig };
      if (newsView.documents.items.length > 0 || newsView.documents.more > 0 || (newsView.answers?.items.length ?? 0) > 0 || (newsView.answers?.more ?? 0) > 0) {
        void queryClient.invalidateQueries({ queryKey: workspaceFilesKey(workspaceId) });
        void queryClient.invalidateQueries({ queryKey: questionsKey(workspaceId) });
      }
    }
  }, [workspaceId, newsView, docsNewsSig, queryClient]);
  const boardNewsView = useMemo(() => boardNews(newsView, recent.data), [newsView, recent.data]);
  // Knowledge: the index says how many entries there are and which are new, and a search or a news line reaches one. The text is
  // read again when the news says something was added, and the reader that shows it keeps its place.
  const knowledgeQuery = useKnowledge(workspaceId, { enabled: active });
  const knowledgeText = knowledgeQuery.data;
  const knowledgeEntries = useMemo(() => (knowledgeText === undefined ? null : parseKnowledge(knowledgeText).entries), [knowledgeText]);
  const knowledgeNews = newsView && !newsView.empty ? newsView.knowledge.items.length + newsView.knowledge.more : 0;
  const knowledgeNewsSig = newsView ? newsView.knowledge.items.map((item) => item.id).join(',') + `:${newsView.knowledge.more}` : '';
  const prevKnowledgeSig = useRef<{ workspaceId: string; sig: string | null }>({ workspaceId, sig: null });
  useEffect(() => {
    if (!newsView) return;
    const prev = prevKnowledgeSig.current;
    prevKnowledgeSig.current = { workspaceId, sig: knowledgeNewsSig };
    if (prev.workspaceId === workspaceId && prev.sig !== null && prev.sig !== knowledgeNewsSig) void queryClient.invalidateQueries({ queryKey: knowledgeFileKey(workspaceId) });
  }, [workspaceId, newsView, knowledgeNewsSig, queryClient]);
  const board = boardQuery.data;
  // The same steps give the same set, so commits that are none of the plan's draw no road again
  const mergedList = recent.data?.commits.length ? recent.data.merged?.join(' ') : undefined;
  const merged = useMemo<ReadonlySet<string> | null>(() => (mergedList === undefined ? null : new Set(mergedList.split(' '))), [mergedList]);
  const commitNotes = useMemo(() => commitNotesOf(board?.cards), [board?.cards]);
  const workspaceFiles = workspaceFilesQuery.data?.files;
  const questions = questionsQuery.data;
  const [showArchived, setShowArchived] = useState(false);

  // Source loading & error indicators
  const parts = [
    { what: 'The plan', query: plan },
    { what: 'The documents', query: guidance },
    { what: 'The commits', query: news },
    { what: 'The notes and files', query: boardQuery },
  ].map(({ what, query }) => ({ what, query, loading: !query.data && !query.isError, failed: !query.data && query.isError }));
  const loading = parts.some((part) => part.loading);
  const problems = parts.filter((part) => part.failed);

  // Logical Areas
  // The work not committed yet: the Code button counts it and the current Area draws one card for each repository that has some.
  // While the Code window is open that section polls the same listing, so this one rests.
  const codeOpen = useCodeWindowOpen(workspaceId);
  const { summary: changes } = useRepoChanges(workspaceId, { enabled: listening && !readOnly, paused: codeOpen });
  const areas = useMemo(
    () => buildBoardAreas({ plan: planView, documents, news: boardNewsView, board, workspaceFiles, artifactCatalog, workspaceNames: [workspaceId, workspaceName], recentRepositoryArtifacts: repositoryArtifacts.data?.items, questions, showArchived, focusNow: built.at }).map((area) => (area.data.current && changes.repos.length > 0 ? { ...area, uncommitted: changes.repos } : area)),
    [planView, documents, boardNewsView, board, workspaceFiles, artifactCatalog, workspaceId, workspaceName, repositoryArtifacts.data?.items, questions, showArchived, changes.repos, built.at],
  );

  // The plan, the documents and the notes make the Areas; the commits only add a line of counts to one, so the decision does not wait for them
  const areasLoading = [plan, guidance, boardQuery].some((query) => !query.data && !query.isError);

  return {
    plan, planView, clock, guidance, newsView, boardNewsView, knowledgeEntries, knowledgeNews, board, commitNotes, workspaceFiles,
    /**
     * The goals as roads; null for a plan without a history, undefined until read. A failed read shows the cards, and they stay while it is
     * read again: the query itself is pending then, as if it had never been asked.
     */
    roads: roadsQuery.data ?? (roadsQuery.isFetched ? null : undefined), merged,
    changes, codeOpen, areas, showArchived, setShowArchived,
    parts, loading, problems, areasLoading,
    /** The files, the document list or the pictures of the repositories were not read yet. */
    filesPending: workspaceFilesQuery.isPending || artifacts.isPending || repositoryArtifacts.isPending,
    questionsPending: questionsQuery.isPending,
    /** The feed keeps a plan draft up to date, or nobody is looking. */
    draftsConnected: connected || !visible,
  };
}
