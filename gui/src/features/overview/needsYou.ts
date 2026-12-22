/**
 * What needs the developer across workspaces, as GET /api/needs-you sends it (core/needs-you), and how the
 * Overview orders it. Pure apart from the query, so the order is tested on its own.
 */

import { useMemo } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { apiFetch } from '../../lib/api/client.js';
import { useChatAttention } from '../chat/useChatAttention.js';
import type { PlanObservation } from '../plan/planFile.js';

export interface WorkspaceNeeds {
  workspaceId: string;
  chatQuestion?: { message: string; timestamp: string; harness: string; options?: string[] };
  /** `holdsUp` is the open work only; `detail` says why it is asked, with its suggested answers; `waiting`: the AI waits in the chat. */
  questions: Array<PlanObservation & { id: string; title: string; holdsUp: string[]; detail?: string; askedBy?: string; at: string; waiting?: true }>;
  proposals: Array<{ id: string; title: string; action: string; by: string; at: string }>;
  failedChecks: Array<{ id: string; title: string; at?: string }>;
  closedByAi: Array<{ id: string; title: string; action: string; by: string; at: string; note?: string }>;
  current?: { id: string; title: string };
  next?: { id: string; title: string; waitsFor: string[] };
}

/** One thing that waits for the developer, wherever it is. */
export type NeedItem =
  | { kind: 'chat'; workspaceId: string; text: string; by: string; at: string }
  | QuestionNeed
  | { kind: 'proposal'; workspaceId: string; id: string; text: string; action: string; by: string; at: string }
  | { kind: 'check'; workspaceId: string; id: string; text: string };

export interface QuestionNeed extends PlanObservation { kind: 'question'; workspaceId: string; id: string; text: string; holdsUp: string[]; detail?: string; by?: string; at: string; waiting?: boolean }

/** A question needs the developer when work waits for its answer, or the AI that asked it waits in the chat. */
export const isUrgent = (question: Pick<QuestionNeed, 'holdsUp' | 'waiting'>) => question.holdsUp.length > 0 || Boolean(question.waiting);

/**
 * How many questions wait for the developer in one workspace, as its Overview card and its left-bar row say it:
 * the AI's chat question and the plan questions that hold up work or have an AI waiting, never the folded ones.
 */
export const waitingQuestionCount = (workspace: Pick<WorkspaceNeeds, 'questions' | 'chatQuestion'>) =>
  workspace.questions.filter(isUrgent).length + Number(Boolean(workspace.chatQuestion));

/** An AI waits in the workspace's chat for the answer: its own chat question, or a plan question it waits on. */
export const waitsInChat = (workspace: Pick<WorkspaceNeeds, 'questions' | 'chatQuestion'>) =>
  Boolean(workspace.chatQuestion) || workspace.questions.some((question) => question.waiting);

/** Share card counts while the summary catches up with newly arrived chat questions. */
export function useWorkspaceQuestionStatus(
  needs: readonly WorkspaceNeeds[] | undefined,
  open: readonly { workspaceId: string; message: string }[],
) {
  return useMemo(() => {
    const byId = new Map(needs?.map(workspace => [workspace.workspaceId, workspace]));
    const chatQuestions = new Map<string, { count: number; message: string }>();
    for (const { workspaceId, message } of open) {
      chatQuestions.set(workspaceId, { count: (chatQuestions.get(workspaceId)?.count ?? 0) + 1, message });
    }
    return (branch: string, id: string) => {
      const summary = byId.get(branch) ?? byId.get(id);
      const byBranch = chatQuestions.get(branch);
      const byWorkspaceId = chatQuestions.get(id);
      const chat = (byBranch?.count ?? 0) >= (byWorkspaceId?.count ?? 0) ? byBranch : byWorkspaceId;
      const chatCount = chat?.count ?? 0;
      const count = summary
        ? waitingQuestionCount(summary) + Math.max(0, chatCount - Number(Boolean(summary.chatQuestion)))
        : chatCount;
      return {
        count,
        inChat: chatCount > 0 || Boolean(summary && waitsInChat(summary)),
        question: count === 1 ? (chat?.message.trim() || summary?.chatQuestion?.message.trim() || undefined) : undefined,
      };
    };
  }, [needs, open]);
}

/**
 * What waits, one workspace at a time, the one that waited longest first; within one, the AI waiting in the chat,
 * then the questions, old approval requests and failed checks. A question nothing and nobody waits for goes `aside`,
 * and does not count as needing the developer.
 */
export function needItems(needs: readonly WorkspaceNeeds[]): { groups: Array<{ workspaceId: string; items: NeedItem[] }>; aside: QuestionNeed[] } {
  const question = (workspaceId: string, entry: WorkspaceNeeds['questions'][number]): QuestionNeed => ({
    kind: 'question', workspaceId, id: entry.id, text: entry.title, holdsUp: entry.holdsUp, detail: entry.detail, by: entry.askedBy, at: entry.at, waiting: entry.waiting,
    ...(entry.dbId ? { dbId: entry.dbId, rev: entry.rev } : {}),
  });
  const groups = needs.map((workspace) => {
    const items: NeedItem[] = [
      ...(workspace.chatQuestion ? [{ kind: 'chat' as const, workspaceId: workspace.workspaceId, text: workspace.chatQuestion.message, by: workspace.chatQuestion.harness, at: workspace.chatQuestion.timestamp }] : []),
      ...workspace.questions.filter(isUrgent).map((entry) => question(workspace.workspaceId, entry)),
      ...workspace.proposals.map((proposal) => ({ kind: 'proposal' as const, workspaceId: workspace.workspaceId, id: proposal.id, text: proposal.title, action: proposal.action, by: proposal.by, at: proposal.at })),
      ...workspace.failedChecks.map((check) => ({ kind: 'check' as const, workspaceId: workspace.workspaceId, id: check.id, text: check.title })),
    ];
    return { workspaceId: workspace.workspaceId, items };
  }).filter((group) => group.items.length > 0)
    // The workspace that has waited longest comes first.
    .sort((a, b) => oldest(a.items).localeCompare(oldest(b.items)));
  const aside = needs.flatMap((workspace) => workspace.questions.filter((entry) => !isUrgent(entry)).map((entry) => question(workspace.workspaceId, entry)))
    .sort((a, b) => a.at.localeCompare(b.at));
  return { groups, aside };
}

function oldest(items: readonly NeedItem[]): string {
  return items.map((item) => ('at' in item ? item.at : '')).filter(Boolean).sort()[0] ?? '9999';
}

/** What the AI closed lately, across workspaces, newest first. */
export function aiClosedLately(needs: readonly WorkspaceNeeds[]): Array<WorkspaceNeeds['closedByAi'][number] & { workspaceId: string }> {
  return needs.flatMap((workspace) => workspace.closedByAi.map((entry) => ({ ...entry, workspaceId: workspace.workspaceId })))
    .sort((a, b) => b.at.localeCompare(a.at));
}

/** Partition cross-workspace needs for Home's urgent-above vs calm-below layout. */
export function summarizeNeeds(needs: readonly WorkspaceNeeds[]) {
  const { groups, aside } = needItems(needs);
  const items = groups.flatMap((group) => group.items);
  const questions = items.filter((item) => item.kind === 'question' || item.kind === 'chat');
  const other = items.filter((item) => item.kind === 'proposal' || item.kind === 'check');
  const closed = aiClosedLately(needs).slice(0, 8);
  const waitingCount = questions.length + other.length;
  return {
    questions,
    aside,
    other,
    closed,
    waitingCount,
    hasUrgent: waitingCount > 0,
  };
}

export const needsYouKey = (ids: readonly string[], asked = '') => ['needs-you', ids.join(','), asked] as const;

/**
 * What needs the developer in the named workspaces, read again every half minute while it is shown. The Overview and
 * the left bar ask for the same active workspaces in the same order, so they share one request. The open chat questions
 * are part of what is asked: when an AI asks something or a question is answered, whichever of them is on screen reads
 * again at once, so the cards and the left bar count it together instead of up to half a minute apart.
 */
export function useNeedsYou(ids: readonly string[], { enabled = true }: { enabled?: boolean } = {}) {
  const { open } = useChatAttention();
  const asked = useMemo(() => open.map((request) => request.id).sort().join(','), [open]);
  return useQuery({
    queryKey: needsYouKey(ids, asked),
    queryFn: async ({ signal }) => {
      // The server caps each request at 100. Include the rest of a long workspace list too.
      const workspaces: WorkspaceNeeds[] = [];
      for (let i = 0; i < ids.length; i += 100) {
        const batch = encodeURIComponent(ids.slice(i, i + 100).join(','));
        const result = await apiFetch<{ workspaces: WorkspaceNeeds[] }>(`/api/needs-you?workspaces=${batch}`, { signal });
        workspaces.push(...result.workspaces);
      }
      return { workspaces };
    },
    enabled: enabled && ids.length > 0,
    refetchInterval: 30_000,
    // No grace period: a key that comes back (a question asked, then answered) holds an older answer, so it is read again.
    staleTime: 0,
    // A new chat question changes the key: keep the last answer on screen until the new one arrives.
    placeholderData: keepPreviousData,
  });
}
