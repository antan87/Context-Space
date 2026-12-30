import type {
  ConversationActivity, ConversationEntry, ConversationSubagent, RoomEntryMeta,
} from '../../../../src/agent/conversation-types.js';
import { isLeftRunning } from '../../../../src/agent/conversation-types.js';
import { stepWait, type StepWait } from '../../../../src/shared/step-wait.js';
import { plainText } from '../../lib/plainText.js';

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
  /** The helpers the agent started in this turn. */
  helpers: ConversationSubagent[];
  /** Its steps and helpers together, in the order they began. */
  parts: (ConversationActivity | ConversationSubagent)[];
  /** The agent's last entry in the turn: the line goes under it. */
  lastIndex: number;
  /** No message came after it, so an agent at work is still on it. */
  latest: boolean;
  /** How long the turn took, when its steps were timed and none was cut off at an unknown moment. */
  seconds?: number;
}

export function turnWork(entries: ConversationEntry[], meta?: readonly RoomEntryMeta[], helpers: readonly ConversationSubagent[] = []): TurnWork[] {
  type OpenTurn = TurnWork & { began: number; from?: number; to: number; timed: boolean; cutOff?: boolean };
  const turns: { began: number; turn: TurnWork }[] = [];
  const open = new Map<string, OpenTurn>();
  const messages: { at?: number; to?: string[]; inTurns: boolean }[] = [];
  // With several agents, a message starts a turn of the ones it is for; the others go on with the turn they are in.
  const isFor = (to: string[] | undefined, who: string | undefined) => !to || !who || to.includes(who);
  const close = (latest: boolean, to?: string[]) => {
    for (const [who, { began, from, to: ended, timed, cutOff, ...turn }] of [...open]) {
      if (!isFor(to, who)) continue;
      open.delete(who);
      turns.push({ began, turn: { ...turn, latest, ...(timed && !cutOff && from !== undefined ? { seconds: Math.max(1, Math.round((ended - from) / 1000)) } : {}) } });
    }
  };
  /** The turn this agent is in, which begins with its first step or helper. */
  const turnOf = (index: number, first: { key: string; startedAt?: number; participantId?: string; agentLabel?: string }): OpenTurn => {
    const { key, startedAt, participantId, agentLabel } = first;
    const known = open.get(participantId ?? '');
    if (known) return known;
    const message = messages.findLast((candidate) => isFor(candidate.to, participantId));
    // Agents that answer in turns share one message, and only the first starts when it is sent.
    const waited = message?.inTurns && message.to?.[0] !== participantId;
    const turn: OpenTurn = {
      key, steps: [], helpers: [], parts: [], lastIndex: index, latest: false, timed: false, began: index,
      ...(participantId ? { participantId } : {}),
      ...(agentLabel ? { agentLabel } : {}),
      from: (waited ? undefined : message?.at) ?? startedAt, to: 0,
    };
    open.set(participantId ?? '', turn);
    return turn;
  };
  const takeEntry = (entry: ConversationEntry, index: number) => {
    const about = meta?.[index];
    const to = about?.targetParticipantIds;
    if (entry.kind === 'user' || to) {
      close(false, to);
      messages.push({ at: about?.createdAt, to, inTurns: about?.turnModeLabel === 'turns' });
      // A message from one agent to another is also among the sender's own words.
      if (entry.kind === 'user') return;
    }
    if (about?.ownTurn && about.participantId) {
      // It went on by itself, maybe hours later: that wait is no part of its work.
      close(false, [about.participantId]);
      messages.push({ at: about.createdAt, to: [about.participantId], inTurns: false });
    }
    let turn = open.get(about?.participantId ?? '');
    if (entry.kind === 'activity') {
      turn = turnOf(index, { key: about?.entryId ?? entry.id, startedAt: entry.startedAt, participantId: about?.participantId, agentLabel: about?.authorLabel });
      turn.steps.push(entry);
      turn.parts.push(entry);
      if (entry.startedAt !== undefined) {
        turn.timed = true;
        // A command left running can end hours after the turn it was started in.
        turn.to = Math.max(turn.to, (entry.background ? undefined : entry.endedAt) ?? entry.startedAt);
        if (!entry.background && entry.status === 'stopped' && entry.endedAt === undefined) turn.cutOff = true;
      }
    } else if (!turn || entry.kind !== 'agent') return;
    turn.lastIndex = index;
    // A message to another agent is dated when that agent took it, which can be long after.
    if (!to) turn.to = Math.max(turn.to, about?.updatedAt ?? about?.createdAt ?? 0);
  };
  const takeHelper = (helper: ConversationSubagent, index: number) => {
    const turn = turnOf(index, {
      key: helper.sessionId, startedAt: helper.startedAt, ...(meta ? { participantId: helper.participantId, agentLabel: helper.participantLabel } : {}),
    });
    turn.helpers.push(helper);
    turn.parts.push(helper);
    turn.lastIndex = index;
    if (helper.startedAt === undefined) return;
    turn.timed = true;
    turn.to = Math.max(turn.to, helper.endedAt ?? helper.startedAt);
  };
  // A helper is kept with the entry that was the last one when it started.
  const startedAfter = new Map<number, ConversationSubagent[]>();
  for (const helper of helpers) {
    const index = Math.min(Math.max(0, helper.anchorEntryIndex), entries.length - 1);
    startedAfter.set(index, [...startedAfter.get(index) ?? [], helper]);
  }
  entries.forEach((entry, index) => {
    takeEntry(entry, index);
    for (const helper of startedAfter.get(index) ?? []) takeHelper(helper, index);
  });
  close(true);
  // In the order they began: the newest is the last.
  return turns.sort((a, b) => a.began - b.began).map(({ turn }) => turn);
}

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/** "4 steps · 3 helpers": how much there is to see of a turn. */
export function workCount({ steps, helpers }: Pick<TurnWork, 'steps' | 'helpers'>): string {
  return [
    ...(steps.length > 0 || helpers.length === 0 ? [plural(steps.length, 'step', 'steps')] : []),
    ...(helpers.length > 0 ? [plural(helpers.length, 'helper', 'helpers')] : []),
  ].join(' · ');
}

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

/** The step that names a run while it works: the one running now, else one waiting its turn (queued). The agent does not wait for a command it left running. */
export function currentStep(steps: ConversationActivity[]): { step: ConversationActivity; queued: boolean } | undefined {
  const running = steps.findLast((step) => step.status === 'in_progress' && !isLeftRunning(step));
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

/** The step went wrong, or its tests did: a command that hands their output on can end well all the same. */
export const stepFailed = ({ status, tests }: ConversationActivity) => status === 'failed' || Boolean(tests?.failed);

/** How long a step ran, or has run so far. Nothing for a step that was not timed, or was stopped at an unknown time. */
export function stepSeconds(step: ConversationActivity, now: number): number | undefined {
  if (step.startedAt === undefined) return undefined;
  const end = step.endedAt ?? (step.status === 'in_progress' || step.status === 'pending' ? now : undefined);
  return end === undefined ? undefined : Math.max(0, Math.floor((end - step.startedAt) / 1000));
}

/** The Steps pane's rows: one per step or helper, with a run of finished reads as one row. */
export type StepRow<S = ConversationActivity> = { key: string; steps: [S, ...S[]] };
export type WorkRow = StepRow | { key: string; helper: ConversationSubagent };

export function stepRows<S extends ConversationActivity>(steps: readonly S[]): StepRow<S>[];
export function stepRows(parts: readonly (ConversationActivity | ConversationSubagent)[]): WorkRow[];
export function stepRows(parts: readonly (ConversationActivity | ConversationSubagent)[]): WorkRow[] {
  const rows: WorkRow[] = [];
  const isRead = (step: ConversationActivity) => step.tool === 'read' && step.status === 'completed' && step.paths.length > 0;
  for (const part of parts) {
    if (!('kind' in part)) {
      rows.push({ key: part.sessionId, helper: part });
      continue;
    }
    const last = rows.at(-1);
    if (last && 'steps' in last && isRead(part) && isRead(last.steps[0])) last.steps.push(part);
    else rows.push({ key: part.id, steps: [part] });
  }
  return rows;
}

/** A row in a few words: "Read 3 files" for a run of reads, else what its step is for. */
export function rowLabel({ steps }: StepRow): string {
  if (steps.length === 1) return stepLabel(steps[0]);
  return `Read ${plural(new Set(steps.flatMap(({ paths }) => paths)).size, 'file', 'files')}`;
}

/** The helper is still busy, or waits for the person to go on. */
export const isAtWork = ({ status }: ConversationSubagent) => status === 'running' || status === 'needs-input';

/** An agent can answer while its helpers and commands go on in the background: what they are at then, when the agent itself is done. */
export function stillAtWork({ helpers, steps }: Pick<TurnWork, 'helpers' | 'steps'>): string | undefined {
  const busy = helpers.filter(isAtWork);
  if (busy.some(({ status }) => status === 'needs-input')) return 'A helper is waiting for your answer';
  const commands = steps.filter(isLeftRunning).length;
  if (!busy.length) return commands ? `${plural(commands, 'command is', 'commands are')} still running` : undefined;
  return commands
    ? `${plural(busy.length, 'helper', 'helpers')} and ${plural(commands, 'command', 'commands')} still running`
    : `${plural(busy.length, 'helper is', 'helpers are')} still working`;
}

/** What a command waits for that the agent left running, when no helper is busy; with it, how many others still run. */
export function leftWaiting({ helpers, steps }: Pick<TurnWork, 'helpers' | 'steps'>): { wait: StepWait; words: string; startedAt?: number } | undefined {
  if (helpers.some(isAtWork)) return undefined;
  const left = steps.filter(isLeftRunning);
  for (const step of left) {
    const wait = stepWait(step);
    if (!wait) continue;
    const others = left.length - 1;
    return { wait, words: others ? `${wait.words} · ${plural(others, 'other command', 'other commands')} still running` : wait.words, startedAt: step.startedAt };
  }
  return undefined;
}

export const helperName = ({ title }: ConversationSubagent) => title.trim() || 'Helper';

/** What a helper did, said and was asked, taken apart. */
export function helperWork({ trace, status }: ConversationSubagent) {
  const steps = trace.filter((entry) => entry.kind === 'activity');
  const words = (...kinds: string[]) => trace.findLast((entry): entry is Extract<typeof entry, { text: string }> => kinds.includes(entry.kind))?.text.trim() || undefined;
  return {
    steps,
    task: words('task'),
    /** What it says between its steps is no answer yet. */
    answer: status === 'done' || status === 'idle' ? words('agent', 'finding') : undefined,
  };
}

/** What a helper is doing now or came to, in one line. */
export function helperNow(helper: ConversationSubagent): string {
  const { steps, answer } = helperWork(helper);
  // Codex names a helper before it says that it runs.
  const begins = helper.status === 'unknown' && helper.startedAt !== undefined && helper.endedAt === undefined;
  switch (begins ? 'running' : helper.status) {
    case 'running': {
      const running = currentStep(steps)?.step;
      const last = stepRows(steps).at(-1);
      return running ? stepLabel(running) : last ? rowLabel(last) : 'Starting';
    }
    case 'needs-input': return 'Waiting for your answer in the chat';
    case 'done': case 'idle': {
      const first = answer?.split('\n').find((line) => /[\p{L}\p{N}]/u.test(line));
      return first ? plainText(first.replace(/^[\s>#*+-]+(?=\s)/, '')) : 'Done';
    }
    case 'failed': return helper.error ? `Failed: ${helper.error}` : 'Failed';
    case 'stopped': return 'Stopped';
    case 'unknown': return 'Not known how it ended';
  }
}

/** How long a helper has worked. Nothing for one of an earlier session. */
export function helperSeconds(helper: ConversationSubagent, now: number): number | undefined {
  const end = helper.endedAt ?? (isAtWork(helper) ? now : undefined);
  return helper.startedAt === undefined || end === undefined ? undefined : Math.max(0, Math.floor((end - helper.startedAt) / 1000));
}

/** "12s", "1m 05s": how long the turn has run. */
export function formatElapsed(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  return `${minutes}m ${String(seconds % 60).padStart(2, '0')}s`;
}
