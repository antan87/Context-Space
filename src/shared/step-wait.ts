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
  /** The repository it names with the one pull request, "owner/name" in small letters. */
  repo?: string;
  /** It names none, so `gh` takes the one of the current branch. Not set when it names one that cannot be read. */
  currentBranch?: true;
}

const HEREDOC = /<<-?\s*(['"]?)(\w+)\1[^\n]*\n[\s\S]*?\n\s*\2(?=\n|$)/g;
const WATCH = /\bgh\s+(?:run\s+watch\b|pr\s+checks\b[^\n;&|]*\s--watch(?!=false\b)\b)/;
const READS_CHECKS = /\bgh\s+(?:pr\s+checks\b|run\s+(?:view|list)\b|pr\s+view\b[^\n;|]*\bstatusCheckRollup\b|api\b[^\n;|]*\/check-runs\b)/;

const PR_COMMAND = /\bgh\s+pr\s+(?:checks|view)\b([^\n;&|)]*)/g;
const PR_CHECKS_COMMAND = /\bgh\s+pr\s+checks\b([^\n;&|)]*)/g;
const EVENT_LISTEN = /\bgh\s+event\s+listen\b([^\n;&|)]*)/g;
const WATCH_FLAG = /\s--watch(?!=false\b)\b/;
/** The options of `gh pr checks` and `gh pr view` that take a value of their own. */
const WITH_VALUE = new Set(['-R', '--repo', '-i', '--interval', '--json', '-q', '--jq', '-t', '--template']);
/** The options of `gh event listen` that take a value of their own. */
const EVENT_WITH_VALUE = new Set(['--resource', '--event', '--subscription', '--count', '--timeout', '-q', '--jq', '-t', '--template']);

/** Unwraps `bash -lc "..."` / `sh -c '...'` only when the quotes wrap the whole command. */
function unwrapShell(title: string): string {
  const trimmed = title.trim();
  const match = /^(?:\S*\/)?(?:ba|z|da)?sh\s+-l?c\s+(['"])/.exec(trimmed);
  if (!match) return title;
  const quote = match[1]!;
  if (trimmed.length <= match[0].length || !trimmed.endsWith(quote)) return title;
  const inner = trimmed.slice(match[0].length, -1);
  if (quote === "'") return inner.includes("'") ? title : inner;
  let out = '';
  for (let index = 0; index < inner.length; index += 1) {
    const char = inner[index]!;
    if (char === '\\') {
      if (index + 1 >= inner.length) return title;
      const next = inner[index + 1]!;
      if (next === '\n') { index += 1; continue; }
      if (next === '\r' && inner[index + 2] === '\n') { index += 2; continue; }
      out += next === '"' || next === '\\' || next === '$' || next === '`' ? next : `\\${next}`;
      index += 1;
    } else if (char === '"') {
      return title;
    } else {
      out += char;
    }
  }
  return out;
}

/** Balanced top-level shell loops in a quote-blanked command, with their start offsets. */
function loopsOf(command: string): Array<{ text: string; start: number }> {
  const loops: Array<{ text: string; start: number }> = [];
  let depth = 0;
  let start = -1;
  for (const match of command.matchAll(/\b(?:for|while|until|done)\b/g)) {
    if (match[0] === 'done') {
      if (depth > 0) {
        depth -= 1;
        if (depth === 0) {
          loops.push({ text: command.slice(start, match.index + match[0].length), start });
          start = -1;
        }
      }
    } else {
      if (depth === 0) start = match.index;
      depth += 1;
    }
  }
  return loops;
}

/** The last two parts of "owner/name", "host/owner/name" or an address; undefined for one that cannot be read, such as $REPO. */
const repoName = (text: string) => /^(?:\S+\/)?([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/.exec(text)?.[1]?.toLowerCase();
const splitWords = (args: string) => (args.match(/(?:'[^']*'|"[^"]*"|[^\s'"])+/g) ?? []).map((word) => word.replace(/['"]/g, ''));

interface Target {
  /** `null` for one that cannot be read, such as "$PR"; undefined when the command names none. */
  pr?: number | null;
  repo?: string;
}

/** What a `gh pr` command is about, from the words after it. */
function targetOf(args: string): Target {
  const words = splitWords(args);
  const target: Target = {};
  for (let index = 0; index < words.length; index += 1) {
    const word = words[index]!;
    if (/^\d*>/.test(word)) {
      if (/>$/.test(word)) index += 1;
    } else if (word.startsWith('-')) {
      const [name, joined] = word.split('=', 2);
      const value = joined ?? (WITH_VALUE.has(word) ? words[index += 1] : undefined);
      if (value && (name === '-R' || name === '--repo')) target.repo = repoName(value);
    } else if (target.pr === undefined) {
      const link = /^https?:\/\/[^/]+\/([^/]+\/[^/]+)\/pull\/(\d+)/.exec(word);
      const number = link?.[2] ?? /^#?(\d+)$/.exec(word)?.[1];
      target.pr = number ? Number(number) : null;
      if (link) target.repo = link[1]!.toLowerCase();
    }
  }
  return target;
}

function eventListenOf(args: string): { target: Target; ci: boolean } {
  const words = splitWords(args);
  const target: Target = {};
  let ci = false;
  for (let index = 0; index < words.length; index += 1) {
    const word = words[index]!;
    if (/^\d*>/.test(word)) {
      if (/>$/.test(word)) index += 1;
    } else if (word.startsWith('-')) {
      const [name, joined] = word.split('=', 2);
      const value = joined ?? (EVENT_WITH_VALUE.has(word) ? words[index += 1] : undefined);
      if (value && name === '--resource') {
        const link = /^https?:\/\/[^/]+\/([^/]+\/[^/]+)\/pull\/(\d+)/.exec(value);
        if (link) {
          target.repo = link[1]!.toLowerCase();
          target.pr = Number(link[2]);
        }
      } else if (value && name === '--event' && /check_suite/i.test(value)) {
        ci = true;
      }
    }
  }
  return { target, ci };
}

/**
 * The command with everything in quotes blanked, at the same length: text in quotes is no command, unless one runs inside
 * it, as in "$(gh pr checks 1)".
 */
function withoutQuoted(command: string): string {
  let out = '';
  // What we are in, the innermost last: double quotes, or the brackets of a command.
  const inside: ('"' | '(')[] = [];
  for (let index = 0; index < command.length; index += 1) {
    const char = command[index]!;
    const quoted = inside.at(-1) === '"';
    if (char === '\\') {
      out += '__'.slice(0, command.length - index);
      index += 1;
    } else if (char === "'" && !quoted) {
      const end = command.indexOf("'", index + 1);
      const length = (end < 0 ? command.length : end + 1) - index;
      out += '_'.repeat(length);
      index += length - 1;
    } else if (char === '"') {
      if (quoted) inside.pop(); else inside.push('"');
      out += '_';
    } else if (quoted && command.startsWith('$(', index)) {
      inside.push('(');
      out += '$(';
      index += 1;
    } else if (quoted) {
      out += char === '\n' ? char : '_';
    } else {
      if (char === '(') inside.push('(');
      else if (char === ')' && inside.at(-1) === '(') inside.pop();
      out += char;
    }
  }
  return out;
}

const uniqueNumbers = (matches: Iterable<RegExpMatchArray>) => [...new Set([...matches].map(([, number]) => Number(number)))];

function prTargetsIn(whole: string, slice: string, offset: number, pattern: RegExp, keep?: (args: string) => boolean): Target[] {
  const targets: Target[] = [];
  for (const found of slice.matchAll(pattern)) {
    if (keep && !keep(found[1]!)) continue;
    const end = offset + found.index + found[0].length;
    targets.push(targetOf(whole.slice(end - found[1]!.length, end)));
  }
  return targets;
}

/** What the step waits for; undefined for one that does something. Whether it still runs is for the caller to know. */
export function stepWait({ tool, title, description }: Pick<ConversationActivity, 'tool' | 'title' | 'description'>): StepWait | undefined {
  if (tool !== 'execute') return undefined;
  // A command over several lines is one: the line ends in a backslash.
  const whole = unwrapShell(title).replace(HEREDOC, '').replace(/\\\r?\n/g, ' ');
  const command = withoutQuoted(whole);
  const waitLoops = loopsOf(command).filter((loop) => /\bsleep\b/.test(loop.text) && READS_CHECKS.test(loop.text));
  const events = [...command.matchAll(EVENT_LISTEN)].map((found) => {
    const end = found.index + found[0].length;
    return eventListenOf(whole.slice(end - found[1]!.length, end));
  });
  const ciEvents = events.filter((event) => event.ci);
  const ci = WATCH.test(command) || waitLoops.length > 0 || ciEvents.length > 0;
  const said = /^wait(?:ing)?\s+((?:for|until|on)\s.+)/i.exec(description ?? '')?.[1];
  if (!ci && !events.length && !said) return undefined;
  if (!ci) {
    const pr = events.find((one) => typeof one.target.pr === 'number')?.target.pr;
    if (said) return { words: `Waiting ${said}`, ci: false, prs: [] };
    return { words: pr ? `Waiting for pull request #${pr}` : 'Waiting for pull request', ci: false, prs: [] };
  }
  // Scope target extraction to the actual wait command so earlier `gh pr view` commands don't pollute it.
  const watchTargets = prTargetsIn(whole, command, 0, PR_CHECKS_COMMAND, (args) => WATCH_FLAG.test(args));
  const eventTargets = ciEvents.map((event) => event.target).filter((one) => one.pr !== undefined || one.repo !== undefined);
  const targets = watchTargets.length ? watchTargets
    : ciEvents.length ? (eventTargets.length ? eventTargets : prTargetsIn(whole, command, 0, PR_COMMAND))
      : waitLoops.length ? waitLoops.flatMap((loop) => prTargetsIn(whole, loop.text, loop.start, PR_COMMAND))
        : prTargetsIn(whole, command, 0, PR_COMMAND);
  const named = [...new Set(targets.flatMap(({ pr }) => typeof pr === 'number' ? [pr] : []))];
  const prs = named.length ? named : uniqueNumbers((description ?? '').matchAll(/#(\d+)\b/g));
  const repo = named.length === 1 ? targets.find(({ pr }) => pr === named[0])?.repo : undefined;
  const target = {
    ci: true, prs, ...(repo ? { repo } : {}),
    ...(!prs.length && targets.length && targets.every((one) => one.pr === undefined && !one.repo) ? { currentBranch: true as const } : {}),
  };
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
  return working ? running.length > 0 && running.every((step) => stepWait(step)?.ci) : running.some((step) => stepWait(step)?.ci);
}
