import type { ConversationActivity, ConversationEntry } from '../../../../src/agent/conversation-types.js';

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

/** "12s", "1m 05s": how long the turn has run. */
export function formatElapsed(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  return `${minutes}m ${String(seconds % 60).padStart(2, '0')}s`;
}
