import { useQuery } from '@tanstack/react-query';
import { waitingPrompts, type ConversationSnapshot } from '../../../src/agent/conversation-types.js';
import { dashboardSessionFetch } from '../features/terminal/client.js';
import { isUrgent, type WorkspaceNeeds } from '../features/overview/needsYou.js';
import { heldTitle } from '../features/plan/heldChange.js';
import { whoName } from '../features/plan/planView.js';
import { sameQuestion } from '../features/progress/stripPlan.js';
import type { Feature, InputRequest } from '../types.js';

type Prompt = ReturnType<typeof waitingPrompts>[number];
type LivePrompt = Prompt & { workspaceId: string };
export const waitingKey = ['waiting-conversations'];

export function useWaitingPrompts(ids: string[], enabled: boolean) {
  return useQuery({
    queryKey: [...waitingKey, ids],
    enabled: enabled && ids.length > 0,
    refetchInterval: 5_000,
    retry: false,
    queryFn: async ({ signal }) => {
      const prompts: LivePrompt[] = [];
      for (let i = 0; i < ids.length; i += 100) {
        const query = new URLSearchParams();
        for (const id of ids.slice(i, i + 100)) query.append('workspace', id);
        const response = await dashboardSessionFetch('/api/conversations/waiting?' + query, { signal });
        if (!response.ok) throw new Error('Could not check conversations.');
        prompts.push(...await response.json());
      }
      return prompts;
    },
  });
}

export type WaitingItem = {
  key: string;
  branch: string;
  text: string;
  by?: string;
  at: number;
} & (
  | { kind: 'plan'; question: WorkspaceNeeds['questions'][number] }
  | { kind: 'held'; held: WorkspaceNeeds['proposals'][number] }
  | { kind: 'cli' }
  | { kind: 'conversation'; prompt: Prompt }
);

export function waitingWork(
  workspaces: Feature[], needs: WorkspaceNeeds[], open: InputRequest[], live: LivePrompt[],
  current?: { branch: string; snapshot: ConversationSnapshot | null },
) {
  const items: WaitingItem[] = [];
  const summaries = new Map(needs.map(summary => [summary.workspaceId, summary]));
  for (const workspace of workspaces) {
    if (workspace.archivedAt) continue;
    const { branchName: branch, id } = workspace;
    const summary = summaries.get(branch) ?? summaries.get(id);
    const decisions = summary?.questions.filter(isUrgent) ?? [];
    for (const question of decisions) {
      items.push({ key: JSON.stringify([branch, 'plan', question.id, question.dbId, question.rev, question.title]),
        kind: 'plan', branch, question, text: question.title, by: question.askedBy, at: Date.parse(question.at) || 0 });
    }
    for (const held of summary?.proposals ?? []) {
      items.push({ key: JSON.stringify([branch, 'held', held.id]), kind: 'held', branch, held, text: heldTitle(held), by: whoName(held.by), at: Date.parse(held.at) || 0 });
    }
    // A terminal question that the plan also holds is listed once, as the decision. Any other one stays listed.
    const asked = open.filter(request => request.workspaceId === branch || request.workspaceId === id);
    const chats = asked.length ? asked : summary?.chatQuestion ? [summary.chatQuestion] : [];
    for (const chat of chats) {
      if (decisions.some(question => sameQuestion(question.title, chat.message))) continue;
      items.push({ key: JSON.stringify([branch, 'cli', chat.timestamp, chat.message]), kind: 'cli', branch,
        text: chat.message, by: chat.harness, at: Date.parse(chat.timestamp) || 0 });
    }
    const polled = live.filter(item => item.workspaceId === branch || item.workspaceId === id);
    // The shown conversation is live here; the others of this workspace come from the poll like any other.
    const prompts = current?.branch === branch
      ? current.snapshot ? [...waitingPrompts(current.snapshot), ...polled.filter(item => item.conversationId !== current.snapshot?.id)] : []
      : polled;
    for (const prompt of prompts) {
      items.push({ key: JSON.stringify([branch, 'conversation', prompt.conversationId, prompt.requestId]),
        kind: 'conversation', branch, prompt, text: prompt.text, by: prompt.by, at: prompt.at });
    }
  }
  return items.sort((a, b) => (a.at || Infinity) - (b.at || Infinity));
}
