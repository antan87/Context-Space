/**
 * @module agent/step-wait
 * Whether a command only waits for something, such as the checks of a pull request. ACP v1 has no state for that, so it
 * is read from the command and from what the agent says the command is for.
 */

import type { ConversationActivity, ConversationSnapshot } from './conversation-types.js';

export interface StepWait {
  /** "Waiting for CI on #733". */
  words: string;
  /** It waits for the checks of a pull request or for a workflow run. */
  ci: boolean;
  /** The pull requests it names. */
  prs: number[];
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

const uniqueNumbers = (matches: Iterable<RegExpMatchArray>) => [...new Set([...matches].map(([, number]) => Number(number)))];

/** What the step waits for; undefined for one that does something. Whether it still runs is for the caller to know. */
export function stepWait({ tool, title, description }: Pick<ConversationActivity, 'tool' | 'title' | 'description'>): StepWait | undefined {
  if (tool !== 'execute') return undefined;
  const command = (SHELL.exec(title.trim())?.[2] ?? title).replace(HEREDOC, '').replace(QUOTED, "''");
  const ci = isWait(command);
  const said = /^wait(?:ing)?\s+((?:for|until|on)\s.+)/i.exec(description ?? '')?.[1];
  if (!ci && !said) return undefined;
  const named = uniqueNumbers(command.matchAll(/\bgh\s+pr\s+(?:checks|view)\s+(\d+)\b/g));
  const prs = !ci ? [] : named.length ? named : uniqueNumbers((description ?? '').matchAll(/#(\d+)\b/g));
  if (said) return { words: `Waiting ${said}`, ci, prs };
  return { words: `Waiting for CI${prs.length ? ` on ${prs.map((pr) => `#${pr}`).join(', ')}` : ''}`, ci, prs };
}

/** All a chat does now is wait for CI: at its only step, or after its answer with the command left running. */
export function waitsForCi({ status, entries, room }: Pick<ConversationSnapshot, 'status' | 'entries' | 'room'>): boolean {
  if (status !== 'working' && status !== 'ready') return false;
  const working = status === 'working';
  if (working && (room?.participants.filter((agent) => agent.status === 'working').length ?? 0) > 1) return false;
  const running = entries.filter((entry): entry is ConversationActivity =>
    entry.kind === 'activity' && entry.status === 'in_progress' && Boolean(entry.background) !== working);
  return running.length > 0 && running.every((step) => stepWait(step)?.ci);
}
