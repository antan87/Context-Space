/**
 * @module mobile/turns
 * Everything a phone can ask: whether this computer is there, what waits for the person, and an answer to it. For each
 * workspace the phone may use that is the chat the workspace shows. What the phone may use is looked up every time.
 */

import { randomUUID } from 'node:crypto';

import { z } from 'zod';

import type { PhoneWorkspaces } from '../shared/phone-access.js';
import type { ReplyOutcome, TurnItem, TurnList } from '../shared/phone-turns.js';
import type { PhoneRequest } from './computer-link.js';
import { ReplySession, type ChatSeen } from './reply-session.js';

export interface TurnsOptions {
  /** The workspaces a phone may use now. None for one that was removed. */
  readonly workspacesOf: (phoneId: string) => PhoneWorkspaces;
  /** Null for a workspace that is gone. */
  readonly workspace: (id: string) => Promise<{ readonly name: string; readonly cwd: string } | null>;
  /** Every workspace that is in use, for a phone that may use all. */
  readonly everyWorkspace: () => Promise<readonly { readonly id: string; readonly name: string; readonly cwd: string }[]>;
  readonly chats: {
    get(cwd: string, id?: string): ChatSeen | null;
    send(cwd: string, id: string, text: string, options: { targetParticipantIds: string[] }): void;
  };
  readonly lastQuestion: (text: string) => string | undefined;
  /** Where a phone finds this computer when it is not on the same network, if it may. */
  readonly awayAddress?: () => string | undefined;
}

interface Bound {
  readonly handle: string;
  readonly cwd: string;
  readonly chatId: string;
  readonly session: ReplySession;
}

const aboutOne = z.looseObject({ workspaceId: z.string() });

export class PhoneTurns {
  /** Per phone and workspace. Kept while a phone is away, so it can still ask whether its answer arrived. */
  private readonly bound = new Map<string, Map<string, Bound>>();

  constructor(private readonly options: TurnsOptions) {}

  async handle(phone: { readonly id: string }, request: PhoneRequest): Promise<{ ok: true; away?: string } | TurnList | { outcome: ReplyOutcome }> {
    if (request.ask === 'health') {
      const away = this.options.awayAddress?.();
      return { ok: true, ...(away ? { away } : {}) };
    }
    if (request.ask === 'turns') return this.list(phone.id);
    if (request.ask !== 'reply' && request.ask !== 'receipt') throw new Error('Not known.');

    const parsed = aboutOne.safeParse(request.with);
    if (!parsed.success) return { outcome: 'invalid' };
    const { workspaceId, ...rest } = parsed.data;
    const found = [...this.bound.get(phone.id) ?? []].find(([, { handle }]) => handle === workspaceId);
    if (!found) return { outcome: 'unavailable' };
    const [id, { cwd, chatId, session }] = found;
    // The person answers the chat they saw, not the one that took its place.
    if (!this.mayUse(phone.id, id) || this.options.chats.get(cwd)?.id !== chatId) return { outcome: 'unavailable' };
    return { outcome: request.ask === 'reply' ? session.reply(rest) : session.receipt(rest) };
  }

  private async list(phoneId: string): Promise<TurnList> {
    const { chats, workspace, everyWorkspace, workspacesOf } = this.options;
    const granted = workspacesOf(phoneId);
    const found = granted === 'all'
      ? (await everyWorkspace()).map((one) => ({ id: one.id, workspace: one }))
      : await Promise.all(granted.map(async (id) => ({ id, workspace: await workspace(id).catch(() => null) })));
    // Finding them took a moment, in which the phone may have lost one, or everything. Nothing waits from here on.
    for (const known of this.bound.keys()) if (!workspacesOf(known).length) this.bound.delete(known);
    const before = this.bound.get(phoneId);
    const now = new Map<string, Bound>();
    const items: TurnItem[] = [];
    const sharedWorkspaces: string[] = [];
    for (const { id, workspace } of found) {
      if (!workspace || !this.mayUse(phoneId, id)) continue;
      sharedWorkspaces.push(workspace.name);
      const chatId = chats.get(workspace.cwd)?.id;
      if (chatId === undefined) continue;
      const known = before?.get(id);
      const bound = known?.chatId === chatId && known.cwd === workspace.cwd ? known : this.bind(phoneId, id, workspace.cwd, chatId);
      now.set(id, bound);
      const card = bound.session.card();
      if (card) items.push({ workspaceId: bound.handle, workspaceName: workspace.name, card });
    }
    if (now.size) this.bound.set(phoneId, now);
    else this.bound.delete(phoneId);
    return { items, sharedWorkspaces };
  }

  private bind(phoneId: string, workspaceId: string, cwd: string, chatId: string): Bound {
    const { chats, lastQuestion } = this.options;
    const session = new ReplySession({
      lastQuestion,
      read: () => {
        const chat = this.mayUse(phoneId, workspaceId) ? chats.get(cwd, chatId) : null;
        return chat?.id === chatId && chat.room?.participants.some(({ status }) => status !== 'ended') ? chat : undefined;
      },
      send: (text, agentId) => chats.send(cwd, chatId, text, { targetParticipantIds: [agentId] }),
    });
    return { handle: randomUUID(), cwd, chatId, session };
  }

  private mayUse(phoneId: string, workspaceId: string): boolean {
    const granted = this.options.workspacesOf(phoneId);
    return granted === 'all' || granted.includes(workspaceId);
  }
}
