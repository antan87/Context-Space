import type { ConversationListItem, ConversationSummary } from '../../../src/agent/conversation-summary.js';

/** How many conversations the menu lists before "Show all". */
export const SHORT_LIST = 5;

/** The list is read every few seconds and the shown conversation is live, so that one is taken as it is now. */
export function listedConversations(list: ConversationListItem[], shown: ConversationSummary | null): ConversationSummary[] {
  if (!shown) return list;
  const listed = list.some(({ id }) => id === shown.id);
  return listed ? list.map((item) => (item.id === shown.id ? shown : item)) : [shown, ...list];
}

/** The newest ones, and any older one that is shown or has something to say, in the order of the list. */
export function shortConversationList<T extends { id: string; status?: string }>(rows: T[], shown: string | undefined): T[] {
  return rows.length <= SHORT_LIST ? rows
    : rows.filter(({ id, status }, index) => index < SHORT_LIST || id === shown || status !== undefined);
}
