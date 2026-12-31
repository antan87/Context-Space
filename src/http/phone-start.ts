/**
 * @module http/phone-start
 * Starts a chat, or goes on with an earlier one, for a phone. The first one of a workspace the same way as the window here:
 * with the agent's own settings. One beside a chat that is open asks before it changes files.
 */

import type { ConversationAgent } from '../agent/acp/catalogue.js';
import { isConversationAgent } from '../agent/acp/catalogue.js';
import { cacheChatAgents } from '../agent/acp/installation.js';
import { agentAccess } from '../agent/conversation-types.js';
import type { Conversations } from '../agent/conversations.js';
import { loadConfig } from '../core/workspace/config.js';
import type { ChatsOptions, OtherChat } from '../mobile/chats.js';
import { prepareForAgent } from './conversation-routes.js';

/** The agents of the chat that is shown start again. Throws when none of them could. */
function reconnect(conversations: Conversations, cwd: string, asksFirst: boolean): void {
  const before = conversations.get(cwd);
  const errors: unknown[] = [];
  const ended = before?.room?.participants ?? [];
  for (const one of ended) {
    // One that only plans or asks comes back as it was.
    const chosen = one.nextMode ?? one.mode?.current;
    const freer = asksFirst && (!chosen || agentAccess({ current: chosen }) === 'edits');
    try {
      conversations.joinParticipant(cwd, before!.id, { agent: one.agent as ConversationAgent, reconnectParticipantId: one.id, ...(freer ? { canEdit: false } : {}) });
    } catch (error) {
      errors.push(error);
    }
  }
  if (errors.length === ended.length) throw errors[0] ?? new Error('There is no chat to go on with.');
}

const isOpen = (conversations: Conversations, cwd: string) => conversations.get(cwd)?.room?.participants.some(({ status }) => status !== 'ended') ?? false;

export function phoneStart(conversations: Conversations, listAgents = cacheChatAgents(), prepare = prepareForAgent): ChatsOptions['start'] {
  return {
    saved: (cwd) => conversations.get(cwd),
    agents: async (cwd) => {
      const installed = (await listAgents()).filter(({ id, installed: there }) => there && isConversationAgent(id));
      const first = conversations.lastAgent(cwd, new Set(installed.map(({ id }) => id))) ?? (await loadConfig({ quiet: true })).defaultAssistant;
      return installed.map(({ id, name }) => ({ agent: id, name, ...(id === first ? { suggested: true as const } : {}) }));
    },
    prepare,
    open: (cwd, agent, previous, mayStill) => conversations.withSerializedRecords(cwd, () => {
      if (!mayStill()) throw new Error('No longer shared with this phone.');
      const before = conversations.get(cwd);
      // Someone opened one here meanwhile. The phone gets that one.
      if (before?.room?.participants.some(({ status }) => status !== 'ended')) return true;
      if ((before?.id ?? null) !== previous) return false;
      if (agent !== null) {
        conversations.start(cwd, agent as ConversationAgent, previous);
        return true;
      }
      reconnect(conversations, cwd, false);
      return true;
    }),
  };
}

const AT_WORK: ReadonlySet<string> = new Set(['starting', 'working', 'stopping', 'changing-model']);

export function phoneOthers(conversations: Conversations): NonNullable<ChatsOptions['others']> {
  const whileShown = (cwd: string, shown: string, mayStill: () => boolean, act: () => void) => conversations.withSerializedRecords(cwd, () => {
    if (!mayStill()) throw new Error('No longer shared with this phone.');
    if (conversations.get(cwd)?.id !== shown) return false;
    act();
    return true;
  });
  return {
    // One without a message has nothing to come back to.
    list: (cwd) => conversations.list(cwd).flatMap(({ id, title, agent, status, waitingFor, startedAt, lastAt, shown }): OtherChat[] => shown || !startedAt ? [] : [{
      id, title, agent, at: lastAt ?? startedAt,
      ...(status === 'ended' ? {} : waitingFor ? { state: 'waiting' as const } : AT_WORK.has(status) ? { state: 'working' as const } : { state: 'waiting' as const }),
    }]),
    start: (cwd, agent, shown, mayStill) => whileShown(cwd, shown, mayStill, () => {
      conversations.start(cwd, agent as ConversationAgent, shown, undefined, { canEdit: false });
    }),
    show: (cwd, id, shown, mayStill) => whileShown(cwd, shown, mayStill, () => {
      conversations.show(cwd, id);
      if (!isOpen(conversations, cwd)) reconnect(conversations, cwd, true);
    }),
    join: (cwd, agent, shown, mayStill) => whileShown(cwd, shown, mayStill, () => {
      conversations.joinParticipant(cwd, shown, { agent: agent as ConversationAgent, canEdit: false });
    }),
    leave: (cwd, id, participantId) => conversations.removeParticipant(cwd, id, participantId),
  };
}
