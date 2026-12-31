/**
 * @module mobile/work
 * What the agents did between two messages, for a phone. One that may approve sees what each step was. Another one only
 * sees what kind of step it was and what the agent says it is for, without commands, paths or file names.
 */

import type { PhoneStep, PhoneSteps, PhoneWork } from '../shared/phone-chats.js';
import type { OpenChat } from './chats.js';

type Entry = OpenChat['entries'][number];
type Meta = NonNullable<OpenChat['room']>['entryMeta'][number];

const MAX_STEPS = 200;
const MAX_WORK = 40;
const MAX_FILES = 100;
const MAX_TITLE = 300;

const KINDS: Readonly<Record<string, string>> = {
  read: 'Read files', edit: 'Changed files', delete: 'Removed files', move: 'Moved files', search: 'Searched',
  execute: 'Ran a command', fetch: 'Looked something up online', think: 'Thought about it',
};
const CHANGES: ReadonlySet<string | undefined> = new Set(['edit', 'delete', 'move']);

interface Turn {
  readonly id: string;
  readonly first: Meta;
  readonly steps: Entry[];
  readonly began?: number;
  ended: number;
  lastIndex: number;
  latest: boolean;
}

function turnsOf({ entries, room }: OpenChat): Turn[] {
  const turns: Turn[] = [];
  const open = new Map<string | undefined, Turn>();
  let asked: number | undefined;
  entries.forEach((entry, index) => {
    const meta = room?.entryMeta[index];
    if (!meta) return;
    if (entry.kind === 'user') {
      // With several agents, a message starts a new turn of the ones it is for. The others go on with theirs.
      const to = meta.targetParticipantIds;
      for (const [who, turn] of [...open]) if (!to || !who || to.includes(who)) { turn.latest = false; open.delete(who); }
      // Agents that answer in turns wait for each other, which is no part of their work.
      asked = meta.turnModeLabel === 'turns' ? undefined : meta.createdAt;
      return;
    }
    const who = meta.participantId;
    let turn = open.get(who);
    if (entry.kind === 'activity') {
      if (meta.ownTurn && turn) { turn.latest = false; turn = undefined; }
      if (!turn) {
        const began = meta.ownTurn ? entry.startedAt : entry.startedAt === undefined ? undefined : asked ?? entry.startedAt;
        turn = { id: meta.entryId, first: meta, steps: [], ...(began === undefined ? {} : { began }), ended: 0, lastIndex: index, latest: true };
        open.set(who, turn);
        turns.push(turn);
      }
      turn.steps.push(entry);
      turn.ended = Math.max(turn.ended, (entry.background ? undefined : entry.endedAt) ?? entry.startedAt ?? 0);
    } else if (!turn || entry.kind !== 'agent') return;
    else turn.ended = Math.max(turn.ended, meta.updatedAt ?? meta.createdAt);
    turn.lastIndex = index;
  });
  return turns;
}

const inside = (file: string, cwd: string) => {
  const path = file.replace(/\\/g, '/');
  const root = `${cwd.replace(/\\/g, '/').replace(/\/$/, '')}/`;
  return path.startsWith(root) ? path.slice(root.length) : path;
};

const changedIn = (steps: readonly Entry[], cwd: string) => [...new Set(steps
  .flatMap(({ tool, status, paths = [] }) => CHANGES.has(tool) && status === 'completed' ? paths : []).map((file) => inside(file, cwd)))];

/** One line for each turn that has steps. `shown` are the messages on the phone: the line goes under one of those. */
export function workOf(chat: OpenChat, cwd: string, shown: readonly { readonly id: string }[]): PhoneWork[] {
  const places = new Map(chat.room?.entryMeta.map(({ entryId }, index) => [entryId, index]));
  const messages = shown.map(({ id }) => ({ id, at: places.get(id) ?? -1 }));
  return turnsOf(chat).slice(-MAX_WORK).flatMap(({ id, first, steps, began, ended, lastIndex, latest }): PhoneWork[] => {
    const after = messages.filter(({ at }) => at <= lastIndex).at(-1)?.id;
    // It belongs to a message that is too long ago for the phone.
    if (!after && messages.length) return [];
    const agent = chat.room?.participants.find((one) => one.id === first.participantId);
    const going = latest && agent !== undefined && ['working', 'stopping'].includes(agent.status);
    const failed = steps.filter(({ status }) => status === 'failed').length;
    return [{
      work: id, after: after ?? null, from: agent?.alias ?? 'Agent', ...(first.authorHarness ? { kind: first.authorHarness } : {}),
      steps: steps.length, changed: changedIn(steps, cwd).length, ...(failed ? { failed } : {}),
      ...(going ? { going: true as const } : began !== undefined && ended > began ? { seconds: Math.max(1, Math.round((ended - began) / 1000)) } : {}),
    }];
  });
}

/** The steps of one turn. `plain` writes out marks that cannot be seen. */
export function stepsOf(chat: OpenChat, cwd: string, work: string, whole: boolean, plain: (text: string) => string): PhoneSteps | null {
  const turn = turnsOf(chat).find(({ id }) => id === work);
  if (!turn) return null;
  const cut = (text: string) => {
    const chars = Array.from(plain(text.slice(0, MAX_TITLE * 2)));
    return chars.length > MAX_TITLE || text.length > MAX_TITLE * 2 ? `${chars.slice(0, MAX_TITLE - 1).join('')}…` : chars.join('');
  };
  const files = changedIn(turn.steps, cwd);
  return {
    steps: turn.steps.slice(-MAX_STEPS).map(({ title, tool, status, description, startedAt, endedAt, tests }, index): PhoneStep => ({
      id: `${turn.steps.length - Math.min(turn.steps.length, MAX_STEPS) + index}`, ...(tool ? { tool } : {}),
      title: whole && title?.trim() ? cut(title) : KINDS[tool ?? ''] ?? 'Used a tool',
      ...(description?.trim() ? { about: cut(description) } : {}),
      state: status === 'completed' ? 'done' : status === 'failed' || status === 'stopped' ? status : 'running',
      ...(startedAt !== undefined && endedAt !== undefined ? { seconds: Math.max(0, Math.round((endedAt - startedAt) / 1000)) } : {}),
      ...(tests ? { tests: { passed: tests.passed, failed: tests.failed } } : {}),
    })),
    ...(turn.steps.length > MAX_STEPS ? { more: true as const } : {}),
    changed: files.length, ...(whole && files.length ? { files: files.slice(0, MAX_FILES).map(cut) } : {}),
  };
}
