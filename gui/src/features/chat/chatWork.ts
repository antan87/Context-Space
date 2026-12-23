import type { ConversationActivity, ConversationEntry, RoomEntryMeta } from '../../../../src/agent/conversation-types.js';

/** A conversation as the chat draws it: the agent's words and cards, with each run of tool calls folded into one item. */
export type ChatItem =
  | { type: 'entry'; entry: Exclude<ConversationEntry, ConversationActivity>; index: number }
  | { type: 'work'; key: string; index: number; steps: ConversationActivity[] };

export function groupWork(entries: ConversationEntry[]): ChatItem[] {
  const items: ChatItem[] = [];
  entries.forEach((entry, index) => {
    if (entry.kind !== 'activity') {
      items.push({ type: 'entry', entry, index });
      return;
    }
    const last = items.at(-1);
    if (last?.type === 'work') last.steps.push(entry);
    else items.push({ type: 'work', key: `${entry.id}:${index}`, index, steps: [entry] });
  });
  return items;
}

/** Everything one agent did between two messages: the chat says it in one line, and the Steps pane lists it. */
export interface TurnWork {
  /** The first step's place in the chat, so an opened turn stays open while it grows. An agent can use a step's id again in a later turn. */
  key: string;
  participantId?: string;
  agentLabel?: string;
  steps: ConversationActivity[];
  /** The agent's last entry in the turn: the line goes under it. */
  lastIndex: number;
  /** No message came after it, so an agent at work is still on it. */
  latest: boolean;
  /** How long the turn took, when its steps were timed and none was cut off at an unknown moment. */
  seconds?: number;
}

export function turnWork(entries: ConversationEntry[], meta?: readonly RoomEntryMeta[]): TurnWork[] {
  const turns: TurnWork[] = [];
  const open = new Map<string, TurnWork & { from?: number; to: number; timed: boolean; cutOff?: boolean }>();
  const messages: { at?: number; to?: string[]; inTurns: boolean }[] = [];
  // With several agents, a message starts a turn of the ones it is for; the others go on with the turn they are in.
  const isFor = (to: string[] | undefined, who: string | undefined) => !to || !who || to.includes(who);
  const close = (latest: boolean, to?: string[]) => {
    for (const [who, { from: began, to: ended, timed, cutOff, ...turn }] of [...open]) {
      if (!isFor(to, who)) continue;
      open.delete(who);
      turns.push({ ...turn, latest, ...(timed && !cutOff && began !== undefined ? { seconds: Math.max(1, Math.round((ended - began) / 1000)) } : {}) });
    }
  };
  entries.forEach((entry, index) => {
    const about = meta?.[index];
    const to = about?.targetParticipantIds;
    if (entry.kind === 'user' || to) {
      close(false, to);
      messages.push({ at: about?.createdAt, to, inTurns: about?.turnModeLabel === 'turns' });
      // A message from one agent to another is also among the sender's own words.
      if (entry.kind === 'user') return;
    }
    const who = about?.participantId ?? '';
    let turn = open.get(who);
    if (entry.kind === 'activity') {
      if (!turn) {
        const message = messages.findLast((candidate) => isFor(candidate.to, about?.participantId));
        // Agents that answer in turns share one message, and only the first starts when it is sent.
        const waited = message?.inTurns && message.to?.[0] !== about?.participantId;
        turn = {
          key: about?.entryId ?? entry.id, steps: [], lastIndex: index, latest: false, timed: false,
          ...(about?.participantId ? { participantId: about.participantId } : {}),
          ...(about?.authorLabel ? { agentLabel: about.authorLabel } : {}),
          from: (waited ? undefined : message?.at) ?? entry.startedAt, to: about?.createdAt ?? 0,
        };
        open.set(who, turn);
      }
      turn.steps.push(entry);
      if (entry.startedAt !== undefined) {
        turn.timed = true;
        turn.to = Math.max(turn.to, entry.endedAt ?? entry.startedAt);
        if (entry.status === 'stopped' && entry.endedAt === undefined) turn.cutOff = true;
      }
    } else if (!turn || entry.kind !== 'agent') return;
    turn.lastIndex = index;
    // A message to another agent is dated when that agent took it, which can be long after.
    if (!to) turn.to = Math.max(turn.to, about?.updatedAt ?? about?.createdAt ?? 0);
  });
  close(true);
  // In the order they began: the newest is the last.
  const began = (turn: TurnWork) => entries.indexOf(turn.steps[0]!);
  return turns.sort((a, b) => began(a) - began(b));
}

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/** The adapter keeps at most this many paths per step (MAX_ACTIVITY_PATHS), so a full list is a lower bound. */
export const ACTIVITY_PATH_CAP = 50;

/**
 * "Read 6 files, ran 2 commands": what a run of work did, in the order the kinds first appeared. A step
 * stopped (or never begun) did not do its work, so it counts as stopped, not as a read or a change; a
 * failed read or change is left to the run's "N failed", and a step with a full path list counts as "50+".
 */
export function summarizeWork(steps: ConversationActivity[]): string {
  const counts = new Map<string, number>();
  const atLeast = new Set<string>();
  const add = (phrase: string, count: number) => counts.set(phrase, (counts.get(phrase) ?? 0) + count);
  for (const step of steps) {
    const files = Math.max(1, step.paths.length);
    if (step.status === 'stopped' || step.status === 'pending') {
      add('stopped', 1);
      continue;
    }
    const fileWork = step.tool === 'read' ? 'read' : step.tool === 'edit' || step.tool === 'delete' || step.tool === 'move' ? 'changed' : null;
    if (fileWork && step.status === 'failed') continue;
    if (fileWork && step.paths.length >= ACTIVITY_PATH_CAP) atLeast.add(fileWork);
    switch (step.tool) {
      case 'read': add('read', files); break;
      case 'edit': case 'delete': case 'move': add('changed', files); break;
      case 'search': add('search', 1); break;
      case 'execute': add('execute', 1); break;
      case 'fetch': add('fetch', 1); break;
      case 'think': add('think', 1); break;
      default: add('other', 1);
    }
  }
  const only = counts.size === 1;
  const words = [...counts].map(([phrase, count]) => {
    switch (phrase) {
      case 'read': return `read ${atLeast.has(phrase) ? `${count}+ files` : plural(count, 'file', 'files')}`;
      case 'changed': return `changed ${atLeast.has(phrase) ? `${count}+ files` : plural(count, 'file', 'files')}`;
      case 'search': return `ran ${plural(count, 'search', 'searches')}`;
      case 'execute': return `ran ${plural(count, 'command', 'commands')}`;
      case 'fetch': return `fetched ${plural(count, 'page', 'pages')}`;
      case 'think': return 'thought it through';
      case 'stopped': return `${plural(count, 'step', 'steps')} stopped`;
      default: return only ? plural(count, 'step', 'steps') : `took ${plural(count, 'other step', 'other steps')}`;
    }
  });
  const text = words.join(', ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** The step that names a run while it works: the one running now, else one waiting its turn (queued). */
export function currentStep(steps: ConversationActivity[]): { step: ConversationActivity; queued: boolean } | undefined {
  const running = steps.findLast((step) => step.status === 'in_progress');
  if (running) return { step: running, queued: false };
  const next = steps.findLast((step) => step.status === 'pending');
  return next && { step: next, queued: true };
}

const FILE_TOOLS = new Set(['read', 'edit', 'delete', 'move']);
const MAX_LABEL_LENGTH = 80;

/** What a command runs, without the set-up around it: `cd app && CI=1 npm test 2>&1 | tail` is "npm test". */
function shortCommand(command: string): string {
  const parts = command.split(/\n|&&|\|\||;/).map((part) => part.trim()).filter(Boolean);
  const main = parts.find((part) => !/^(?:cd|export|set|source|mkdir|sleep|echo)\b/.test(part)) ?? parts[0] ?? '';
  return main
    .split(/\s\|\s|\s\d?>|\s&>|<</)[0]!
    .replace(/^\(+\s*/, '')
    .replace(/^(?:[A-Za-z_]\w*=\S*\s+)+/, '')
    .replace(/^timeout\s+\S+\s+/, '')
    .trim();
}

/** A step in a few words: the agent's own, else a short form of its title. The full title is shown when the step is opened. */
export function stepLabel(step: ConversationActivity): string {
  if (step.description) return step.description;
  const title = step.title.trim();
  if (!title) return 'Agent activity';
  if (step.tool === 'execute') {
    const command = shortCommand(title);
    if (/^(?:python3?|node)(?:\s+-)?$/.test(command)) return 'Run a script';
    const label = `Run ${command || title.split('\n')[0]}`;
    return label.length > MAX_LABEL_LENGTH ? `${label.slice(0, MAX_LABEL_LENGTH - 1).trimEnd()}…` : label;
  }
  // "Read gui/src/chat/draft.ts" is "Read draft.ts": the pane shows the whole path when the step is opened.
  if (step.tool && FILE_TOOLS.has(step.tool) && step.paths.length === 1) {
    const path = step.paths[0]!;
    const shown = title.split(/\s+/).find((word) => word.includes('/') && (path === word || path.endsWith(`/${word}`)));
    if (shown) return title.replace(shown, fileName(shown));
  }
  return title.split('\n')[0]!;
}

export const fileName = (path: string) => path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;

/** How long a step ran, or has run so far. Nothing for a step that was not timed, or was stopped at an unknown time. */
export function stepSeconds(step: ConversationActivity, now: number): number | undefined {
  if (step.startedAt === undefined) return undefined;
  const end = step.endedAt ?? (step.status === 'in_progress' || step.status === 'pending' ? now : undefined);
  return end === undefined ? undefined : Math.max(0, Math.floor((end - step.startedAt) / 1000));
}

/** The Steps pane's rows: one per step, with a run of finished reads as one row. */
export type StepRow = { key: string; steps: ConversationActivity[] };

export function stepRows(steps: ConversationActivity[]): StepRow[] {
  const rows: StepRow[] = [];
  const isRead = (step: ConversationActivity | undefined) => step?.tool === 'read' && step.status === 'completed' && step.paths.length > 0;
  for (const step of steps) {
    const last = rows.at(-1);
    if (last && isRead(step) && isRead(last.steps[0])) last.steps.push(step);
    else rows.push({ key: step.id, steps: [step] });
  }
  return rows;
}

/** "12s", "1m 05s": how long the turn has run. */
export function formatElapsed(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  return `${minutes}m ${String(seconds % 60).padStart(2, '0')}s`;
}
