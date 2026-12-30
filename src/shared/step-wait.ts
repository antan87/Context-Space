/**
 * @module shared/step-wait
 * Whether a command only waits for something, such as the checks of a pull request. ACP v1 has no state for that, so it
 * is read from the command and from what the agent says the command is for.
 */

import type { ConversationActivity, ConversationSnapshot } from '../agent/conversation-types.js';

export interface StepWait {
  /** "Waiting for CI on #733". */
  words: string;
  /** It waits for the checks of a pull request or for a workflow run. */
  ci: boolean;
  /** The pull requests it names. */
  prs: number[];
  /** It names none, so `gh` takes the one of the current branch. Not set when it names one that cannot be read. */
  currentBranch?: true;
}

const SHELL = /^(?:\S*\/)?(?:ba|z|da)?sh\s+-l?c\s+(['"])([\s\S]*)\1\s*$/;
const HEREDOC = /<<-?\s*(['"]?)(\w+)\1[^\n]*\n[\s\S]*?\n\s*\2(?=\n|$)/g;
/** Text in quotes is no command, unless one runs inside it: "$(gh pr checks 1)". */
const QUOTED = /'[^']*'|"(?:[^"\\$]|\\.|\$(?!\())*"/g;
const WATCH = /\bgh\s+(?:run\s+watch\b|pr\s+checks\b[^\n;&|]*\s--watch\b)/;
const LOOP = /\b(?:for|while|until)\b[\s\S]*\bdone\b/;
const READS_CHECKS = /\bgh\s+(?:pr\s+checks\b|run\s+(?:view|list)\b|pr\s+view\b[^\n;|]*\bstatusCheckRollup\b|api\b[^\n;|]*\/check-runs\b)/;

const isWait = (command: string): boolean => {
  if (WATCH.test(command)) return true;
  const loop = LOOP.exec(command)?.[0];
  return loop !== undefined && /\bsleep\b/.test(loop) && READS_CHECKS.test(loop);
};

const PR_COMMAND = /\bgh\s+pr\s+(?:checks|view)\b([^\n;&|)]*)/g;
/** The options of `gh pr checks` and `gh pr view` that take a value of their own. */
const WITH_VALUE = new Set(['-R', '--repo', '-i', '--interval', '--json', '-q', '--jq', '-t', '--template']);

/** The pull request a command names: its number, `null` for one that cannot be read, such as "$PR", or undefined for none. */
function selector(args: string): number | null | undefined {
  const words = args.match(/(?:'[^']*'|"[^"]*"|[^\s'"])+/g) ?? [];
  for (let index = 0; index < words.length; index += 1) {
    const word = words[index]!;
    if (/^\d*>/.test(word)) {
      if (/>$/.test(word)) index += 1;
    } else if (word.startsWith('-')) {
      if (WITH_VALUE.has(word)) index += 1;
    } else {
      const number = /^(?:#?|https?:\/\/\S+\/pull\/)(\d+)\/?$/.exec(word.replace(/['"]/g, ''))?.[1];
      return number ? Number(number) : null;
    }
  }
  return undefined;
}

const uniqueNumbers = (matches: Iterable<RegExpMatchArray>) => [...new Set([...matches].map(([, number]) => Number(number)))];

/** What the step waits for; undefined for one that does something. Whether it still runs is for the caller to know. */
export function stepWait({ tool, title, description }: Pick<ConversationActivity, 'tool' | 'title' | 'description'>): StepWait | undefined {
  if (tool !== 'execute') return undefined;
  const whole = (SHELL.exec(title.trim())?.[2] ?? title).replace(HEREDOC, '');
  const command = whole.replace(QUOTED, "''");
  const ci = isWait(command);
  const said = /^wait(?:ing)?\s+((?:for|until|on)\s.+)/i.exec(description ?? '')?.[1];
  if (!ci && !said) return undefined;
  const selectors = [...whole.matchAll(PR_COMMAND)].map(([, args]) => selector(args!));
  const named = [...new Set(selectors.filter((pr) => typeof pr === 'number'))];
  const prs = !ci ? [] : named.length ? named : uniqueNumbers((description ?? '').matchAll(/#(\d+)\b/g));
  const target = { ci, prs, ...(ci && !prs.length && selectors.length && selectors.every((pr) => pr === undefined) ? { currentBranch: true as const } : {}) };
  if (said) return { words: `Waiting ${said}`, ...target };
  return { words: `Waiting for CI${prs.length ? ` on ${prs.map((pr) => `#${pr}`).join(', ')}` : ''}`, ...target };
}

/** All a chat does now is wait for CI: at its only step, or after its answer with the command left running. */
export function waitsForCi({ status, entries, room, subagents }: Pick<ConversationSnapshot, 'status' | 'entries' | 'room' | 'subagents'>): boolean {
  if (status !== 'working' && status !== 'ready') return false;
  const working = status === 'working';
  // `status` is that of the agent in focus: another one can work while it is ready.
  if ((room?.participants?.filter((agent) => agent.status === 'working').length ?? 0) > (working ? 1 : 0)) return false;
  if (subagents?.some((helper) => helper.status === 'running' || helper.status === 'needs-input')) return false;
  const running = entries.filter((entry): entry is ConversationActivity =>
    entry.kind === 'activity' && entry.status === 'in_progress' && Boolean(entry.background) !== working);
  return running.length > 0 && running.every((step) => stepWait(step)?.ci);
}
