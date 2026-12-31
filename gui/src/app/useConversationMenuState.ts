import { useSyncExternalStore } from 'react';
import { conversationPath } from '../features/chat/useConversationView.js';
import { conversationDraftState, subscribeToDrafts } from '../features/chat/conversationDrafts.js';
import { dashboardSessionFetch } from '../lib/requests/terminals.js';
import { isEventBusConnected } from '../lib/api/eventBus.js';
import { workspaceDraftKeys } from '../lib/draftStorage.js';
import { asksToShip } from '../../../src/agent/asks-to-ship.js';
import type { ConversationSummary } from '../../../src/agent/conversation-summary.js';
import type { Feature } from '../types.js';

const WAITING = { permission: 'Command request', 'sign-in': 'Sign-in', question: 'Question', reply: 'Question' } as const;
/** The work is done and stands still for a yes. */
export const SHIP = 'Asks to push, merge or release';
/** It runs, but only to wait for the checks of a pull request. */
export const CI = 'Waiting for CI';
export type ConversationState = typeof WAITING[keyof typeof WAITING] | typeof SHIP | 'Running' | typeof CI | 'Unsent';

/** The chat of a workspace that is not open, as a list shows it: no stream is held and none of its messages are sent. */
export const conversationSummaryQuery = (branchName: string, busConnected = isEventBusConnected()) => ({
  queryKey: ['workspace-menu-conversation', branchName],
  queryFn: async ({ signal }: { signal: AbortSignal }): Promise<ConversationSummary | null> => {
    const response = await dashboardSessionFetch(`${conversationPath(branchName)}/summary`, { signal });
    if (!response.ok) throw new Error('Conversation unavailable.');
    return response.json();
  },
  staleTime: 20_000,
  refetchInterval: busConnected ? (false as const) : 20_000,
  retry: false,
});

/**
 * The conversations with a message that was not sent, a line for each id. Only which ones, as text: the menu must not be
 * drawn again for each letter that is typed.
 */
export const useUnsentDrafts = (draftKey: string) => useSyncExternalStore(subscribeToDrafts,
  () => Object.entries(conversationDraftState(draftKey).drafts).filter(([, draft]) => draft.text.trim() || draft.files?.length)
    .map(([id]) => id).join('\n'), () => '');

/** The one thing to say about a conversation: what it waits for, that it runs, or that a message was not sent. */
export function conversationStatus(chat: Partial<Pick<ConversationSummary, 'status' | 'waitingFor' | 'waitsForCi' | 'asks' | 'otherRunning'>> | null | undefined, unsent: boolean) {
  const status: ConversationState | undefined = chat?.waitingFor ? (WAITING[chat.waitingFor] === 'Question' && asksToShip(chat.asks) ? SHIP : WAITING[chat.waitingFor])
    : chat?.waitsForCi && !chat.otherRunning ? CI
    : chat?.otherRunning || chat?.status === 'working' || chat?.status === 'starting' || chat?.status === 'stopping' ? 'Running'
      : unsent ? 'Unsent' : undefined;
  return { status, waiting: Boolean(chat?.waitingFor) };
}

export function useConversationMenuState(workspace: Feature | undefined, chat: ConversationSummary | null | undefined) {
  const draftKey = workspace ? workspaceDraftKeys(workspace).current : '';
  return { ...conversationStatus(chat, useUnsentDrafts(draftKey) !== ''), title: chat?.title };
}
