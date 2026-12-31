/**
 * The Now line of the Board: what is happening, what waits and what is new, and where each of them leads.
 */

import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import type { UseQueryResult } from '@tanstack/react-query';
import { apiFetch } from '../../lib/api/client.js';
import { lineNoteViewer } from '../../lib/content/codeLineNotes.js';
import type { KnowledgeEntry } from '../knowledge/knowledgeEntries.js';
import { focusOf } from '../plan/focus.js';
import { usePlanReadFailed, type PlanFileView } from '../plan/planFile.js';
import { useMarkNewsSeen, type WhatsNewView } from '../plan/whatsNew.js';
import { codeRequests, invalidateReferenceIntent, openCodeWindow, referenceIntentIsCurrent, type ReferenceTarget } from '../workspace-shell/openRequests.js';
import { knowledgeTarget, type ReaderTarget } from './boardActions.js';
import type { BoardArea } from './areas/types.js';
import { fileTitle } from './boardDock.js';
import type { NavItem } from './boardNav.js';
import { requestNotesView } from './commitNotes.js';
import { firstWaiting, newsLines as buildNewsLines, nowLineParts, nowLineTarget, type NewsLine } from './nowLine.js';

interface BoardNewsOptions {
  workspaceId: string;
  active: boolean;
  plan: UseQueryResult<PlanFileView, Error>;
  clock: number;
  newsView: WhatsNewView | undefined;
  areas: BoardArea[];
  knowledgeEntries: KnowledgeEntry[] | null;
  /** The Area that is open, if any. */
  stepped: { areaId: string; phase: 'open' | 'closing' } | null;
  /** The Board's own element: the buttons of the line are looked up in it. */
  root: RefObject<HTMLDivElement | null>;
  recordBoardJump: (originEl?: HTMLElement | null, originAreaId?: string) => void;
  jumpToItem: (item: Pick<NavItem, 'areaId' | 'nodeId' | 'readerTarget'>, openReader?: boolean, lightOnly?: boolean) => void;
  jumpToArea: (areaId: string) => void;
  show: (target: ReaderTarget, from: HTMLElement | null, preserveIntent?: boolean) => void;
}

export function useBoardNews({
  workspaceId, active, plan, clock, newsView, areas, knowledgeEntries, stepped, root, recordBoardJump, jumpToItem, jumpToArea, show,
}: BoardNewsOptions) {
  const planView = plan.data;
  const focus = useMemo(() => focusOf(planView, undefined, clock), [planView, clock]);
  const planError = usePlanReadFailed(workspaceId, plan);
  const nowParts = useMemo(() => nowLineParts({ plan: planView, planError, focus, areas, news: newsView, now: new Date(clock) }), [planView, planError, focus, areas, newsView, clock]);
  const newsLines = useMemo(() => (newsView && !newsView.empty ? buildNewsLines(newsView, areas, new Date(clock), knowledgeEntries ?? []) : []), [newsView, areas, clock, knowledgeEntries]);
  const markSeen = useMarkNewsSeen(workspaceId);
  const newsAnswerOrigin = useRef<{ areaId: string; key: string } | null>(null);
  useEffect(() => {
    if (!active || stepped?.phase !== 'open' || stepped.areaId !== newsAnswerOrigin.current?.areaId) newsAnswerOrigin.current = null;
  }, [active, stepped]);
  const [returnNewsLine, setReturnNewsLine] = useState<{ key: string; sequence: number }>();
  const pendingNewsReturn = useRef<string | null>(null);
  useEffect(() => {
    if (stepped || !active || !pendingNewsReturn.current) return;
    const key = pendingNewsReturn.current;
    pendingNewsReturn.current = null;
    setReturnNewsLine((previous) => ({ key, sequence: (previous?.sequence ?? 0) + 1 }));
  }, [stepped, active]);
  const goToNow = useCallback(() => {
    const target = nowLineTarget(areas, focus);
    if (!target) return;
    const originBtn = root.current?.querySelector<HTMLElement>('[data-testid="board-now-main"]');
    recordBoardJump(originBtn);
    if (target.nodeId) jumpToItem({ areaId: target.areaId, nodeId: target.nodeId }, false, true);
    else jumpToArea(target.areaId);
  }, [root, areas, focus, jumpToItem, jumpToArea, recordBoardJump]);
  const goToQuestion = useCallback(() => {
    const waiting = firstWaiting(areas);
    if (waiting) {
      const originBtn = root.current?.querySelector<HTMLElement>('[data-testid="board-now-question"]');
      recordBoardJump(originBtn);
      jumpToItem(waiting, false);
    }
  }, [root, areas, jumpToItem, recordBoardJump]);
  const goToNews = useCallback(async (line: NewsLine) => {
    const originBtn = root.current?.querySelector<HTMLElement>('[data-testid="board-now-news"]');
    // A knowledge line opens Knowledge in the reader, on its entry or at the top
    if (line.lineNote) {
      const note = line.lineNote;
      if (lineNoteViewer(note.path) === 'reader') {
        invalidateReferenceIntent();
        show({ path: note.path, title: fileTitle(note.path), line: note.line, endLine: note.endLine, lineNoteId: note.id, ...(note.repo ? { repo: { name: note.repo, path: '' } } : {}) }, originBtn ?? null);
      } else if (!note.repo) {
        openCodeWindow(workspaceId, { opener: originBtn, workspaceFile: { workspaceId, file: note.path, line: note.line, lineNoteId: note.id } });
      } else {
        // Resolve the actual checkout (including in-place repositories), never guess its path.
        const intent = invalidateReferenceIntent();
        const named = `${note.repo}/${note.path}`;
        codeRequests.open(workspaceId, { kind: 'locating', path: named, line: note.line, intent });
        openCodeWindow(workspaceId, { opener: originBtn, preserveIntent: true });
        try {
          const result = await apiFetch<{ status: string; target?: ReferenceTarget }>(`/api/workspace/${encodeURIComponent(workspaceId)}/files/reference?${new URLSearchParams({ path: named })}`);
          if (!referenceIntentIsCurrent(intent) || !root.current?.isConnected) return;
          if (result.status === 'found' && result.target?.origin.kind === 'repository') {
            const target = result.target;
            const origin = target.origin as Extract<ReferenceTarget['origin'], { kind: 'repository' }>;
            openCodeWindow(workspaceId, { opener: originBtn, preserveIntent: true, file: { repoName: origin.repoName, repoPath: origin.repoPath, file: target.file, line: note.line, lineNoteId: note.id } });
          } else codeRequests.open(workspaceId, { kind: 'not-found', path: named, line: note.line, reason: 'missing', intent });
        } catch (error) {
          if (referenceIntentIsCurrent(intent) && root.current?.isConnected) codeRequests.open(workspaceId, { kind: 'not-found', path: named, line: note.line, reason: 'error', message: error instanceof Error ? error.message : 'Could not locate this file.', intent });
        }
      }
      return;
    }
    if (line.knowledge) {
      invalidateReferenceIntent();
      show(knowledgeTarget(line.knowledge.entry), originBtn ?? null);
      return;
    }
    if (line.reviewCommit) {
      if (line.notesInView) requestNotesView(line.reviewCommit.repo, line.reviewCommit.sha);
      openCodeWindow(workspaceId, { opener: originBtn ?? null, commit: line.reviewCommit });
      return;
    }
    if (!line.jump) return;
    newsAnswerOrigin.current = line.jump.areaId.startsWith('question:') ? { areaId: line.jump.areaId, key: line.key! } : null;
    recordBoardJump(originBtn);
    if (line.jump.nodeId) jumpToItem({ areaId: line.jump.areaId, nodeId: line.jump.nodeId, readerTarget: line.jump.readerTarget }, false);
    else jumpToArea(line.jump.areaId);
  }, [root, jumpToItem, jumpToArea, recordBoardJump, show, workspaceId]);

  /** Leaving an answer that a line of the news opened: the news open again, at that line. */
  const backToNews = useCallback((areaId: string) => {
    if (newsAnswerOrigin.current?.areaId !== areaId) return;
    pendingNewsReturn.current = newsAnswerOrigin.current.key;
    newsAnswerOrigin.current = null;
  }, []);

  return { focus, nowParts, newsLines, markSeen, goToNow, goToQuestion, goToNews, returnNewsLine, backToNews };
}
