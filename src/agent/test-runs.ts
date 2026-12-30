/**
 * @module agent/test-runs
 * The tests among an agent's commands: how many passed and failed, and how long the same run took the last time.
 *
 * Both are read from what is there already, the command and what it wrote. When that is not clear, nothing is said.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { TestCounts } from './conversation-types.js';

/** Options that change how tests run or are told, not which ones: runs that differ only in these count as the same. */
const SAME_TESTS = /^(?:--(?:max-?workers|workers|reporter|output|silent|color|no-color|bail|verbose)|-j|-q|-v)(?:=|$)/i;
/** Of those, the ones that take the next word as their value. */
const TAKES_VALUE = /^(?:--(?:max-?workers|workers|reporter|output)|-j)$/i;
/** What only moves around or looks at the output, and takes no time worth telling. */
const QUICK = new Set([
  'echo', 'printf', 'tail', 'head', 'grep', 'rg', 'cat', 'ls', 'sed', 'awk', 'tee', 'wc', 'sort', 'uniq', 'cut', 'tr', 'jq', 'find', 'diff',
  'mkdir', 'rm', 'cp', 'mv', 'ln', 'touch', 'chmod', 'mktemp', 'date', 'pwd', 'git', 'gh', 'python', 'python3', 'ps', 'pgrep', 'pkill', 'ss', 'free', 'uptime', 'nproc',
  'true', 'false', 'set', 'unset', 'local', 'trap', 'test', '[', '[[', 'for', 'while', 'until', 'if', 'elif', 'case', 'esac', 'done', 'fi', '}', 'wait', 'exit', 'return', 'break', 'continue', 'function',
]);
const SCRIPT_RUNNERS = new Set(['npm', 'pnpm', 'yarn', 'bun']);

/** The parts of a shell command between `&&`, `|`, `;` and new lines, as words. What is in quotes stays together. */
function commandParts(command: string): string[][] {
  // A script handed to another program is no command of its own.
  const shell = command.replace(/<<-?\s*(['"]?)(\w+)\1([^\n]*)\n[\s\S]*?\n\s*\2(?=\s|$)/g, '$3');
  const parts: string[][] = [[]];
  for (const [token] of shell.matchAll(/(?:\d*|&)>>?(?:&\d|\s*[^\s|&;()]+)|(?:[^\s"'|&;()\n\\<>]|\\[\s\S]|"(?:\\[\s\S]|[^"\\])*"|'[^']*')+|[|&;()\n]/g)) {
    if (/^[|&;()\n]$/.test(token)) parts.push([]);
    else if (!/^(?:\d*|&)>/.test(token)) parts.at(-1)!.push(token);
  }
  return parts;
}

/** The program with its words, without what stands before it: `CI=1 timeout 60 npx vitest` runs vitest. The variables it sets are apart. */
function program(words: string[]): { variables: string[]; run: string[] } {
  const variables: string[] = [];
  let run = words;
  for (;;) {
    const [first = '', second = ''] = run;
    if (/^\w+=/.test(first)) {
      variables.push(first);
      run = run.slice(1);
    } else if (first === '-u') {
      variables.push(`-u ${second}`);
      run = run.slice(2);
    } else if (['do', 'then', 'else', '{', '!', 'time', 'command', 'env', 'export', 'npx', 'bunx', 'exec', 'nohup'].includes(first)) run = run.slice(1);
    else if (first === 'timeout') run = run.slice(2);
    else if (/^python3?$/.test(first) && second === '-m') run = run.slice(2);
    else return { variables, run };
  }
}

function runsTests([name = '', ...words]: string[]): boolean {
  const [first] = words;
  if (SCRIPT_RUNNERS.has(name)) {
    const at = words.findIndex((word, index) => !word.startsWith('-') && !/^(?:--prefix|-C|--dir|--cwd|-w|--workspace)$/.test(words[index - 1] ?? ''));
    const script = words[at] === 'run' ? words[at + 1] : words[at];
    return script === 't' || /^test(?::|$)/.test(script ?? '');
  }
  switch (name) {
    case 'vitest': return !words.some((word) => ['--version', '--help', 'list'].includes(word));
    case 'playwright': return first === 'test' && !words.includes('--list');
    case 'jest': case 'pytest': return !words.some((word) => ['--version', '--help', '--listTests', '--collect-only', '--co'].includes(word));
    case 'node': return words.includes('--test');
    case 'cargo': return first === 'test' && !words.some((word) => ['--no-run', '--list', '--help'].includes(word));
    case 'go': return first === 'test' && !words.some((word) => /^--?(?:c|list)(?:=|$)/.test(word));
    default: return false;
  }
}

/** Says which tests a command runs, the same for every run of them; undefined when it runs none. */
export function testCommand(command: string): string | undefined {
  const parts = commandParts(command).map(program);
  const lastTests = parts.map(({ run }) => runsTests(run)).lastIndexOf(true);
  if (lastTests < 0) return undefined;
  return parts.flatMap(({ variables, run }, index) => {
    const [name = ''] = run;
    // Where it goes and what it sets can make them other tests, but not once they have run.
    if (name === 'cd' || !name) return index < lastTests ? [[...variables, ...run].join(' ')] : [];
    // What else it does takes its time too, so a build before the tests makes it another run.
    if (QUICK.has(name)) return [];
    return [[...variables, ...run.filter((word, at) => !SAME_TESTS.test(word) && !TAKES_VALUE.test(run[at - 1] ?? ''))].join(' ')];
  }).filter(Boolean).join(' && ');
}

const WORDS = '(?:failed|passed|skipped|deselected|xfailed|xpassed|warnings?|errors?)';
const PYTEST = new RegExp(`^(?:=+ )?(?:\\d+ ${WORDS}(?:, )?)+ in [\\d.]+s`);
/** It starts only where a number does: trying every digit of a very long one would hold up the app. */
const count = (text: string, word: string) => Number(new RegExp(`(?<!\\d)(\\d+) ${word}`).exec(text)?.[1] ?? 0);

/** How the tests came out, by the summaries their programs write; several are added up. */
export function testCounts(output: string): TestCounts | undefined {
  let passed = 0;
  let failed = 0;
  let unclear = false;
  const seen = new Set<string>();
  // The same summary again is the same run told twice, or run twice. Adding it up would say too much.
  const add = (summary: string, ok: number, bad: number, canRepeat = false) => {
    if (!ok && !bad) return;
    if (seen.has(summary) && !canRepeat) unclear = true;
    seen.add(summary);
    passed += ok;
    failed += bad;
  };
  // Node tells a run over several lines, which only together say whether it is another one.
  let node = new Map<string, string>();
  const endNode = () => {
    add([...node].join('\n'), Number(node.get('pass') ?? 0), Number(node.get('fail') ?? 0));
    node = new Map();
  };
  // Playwright tells what failed on a line without a time, before the line with what passed, if anything did.
  let failedAlone = '';
  for (const line of output.split('\n')) {
    const [, nodeName, nodeCount] = /^(?:#|ℹ) (tests|suites|pass|fail|cancelled|skipped|todo|duration_ms) ([\d.]+)\s*$/.exec(line) ?? [];
    if (!nodeName || node.has(nodeName)) endNode();
    if (nodeName) {
      node.set(nodeName, nodeCount!);
      continue;
    }
    const ok = count(line, 'passed');
    const bad = count(line, 'failed');
    if (/^\s{2,}\d+ (?:passed|failed)(?: \([\d.]+(?:ms|s|m|h)\))?\s*$/.test(line)) {
      add(line, ok, bad, bad > 0 && line !== failedAlone);
      failedAlone = bad ? line : '';
    } else if (/^\s*Tests:?\s+(?:\d+ \w+(?:,| \|)? ?)+/.test(line)) add(line, ok, bad);
    else if (PYTEST.test(line)) add(line, ok, bad + count(line, 'errors?'));
    // Cargo tells every part of one run on its own, and small ones look the same.
    else if (/^test result: \w+\. \d+ passed; \d+ failed;/.test(line)) add(line, ok, bad, true);
  }
  endNode();
  return !unclear && (passed || failed) ? { passed, failed } : undefined;
}

const MAX_TIMES = 200;
/** A command can be long and can have a password in it, so only its hash is kept. */
const keyOf = (command: string) => createHash('sha256').update(command).digest('hex');

interface Time { seconds: number; endedAt: number }

/** How long each run of tests took the last time, per workspace. Kept with the output of its chats, and gone with it. */
export class TestTimes {
  private readonly known = new Map<string, Map<string, Time>>();

  constructor(private readonly folder: (cwd: string) => string | undefined) {}

  last(cwd: string, command: string): number | undefined {
    return this.of(cwd).get(keyOf(command))?.seconds;
  }

  /** A run ended. What it wrote can come late, so one that ended before the last known one changes nothing. */
  took(cwd: string, command: string, seconds: number, endedAt: number): void {
    const times = this.of(cwd);
    const key = keyOf(command);
    const known = times.get(key);
    if (known && (known.endedAt > endedAt || (known.endedAt === endedAt && known.seconds === seconds))) return;
    // The newest are at the end, so the oldest go first.
    times.delete(key);
    times.set(key, { seconds, endedAt });
    for (const oldest of [...times.keys()].slice(0, Math.max(0, times.size - MAX_TIMES))) times.delete(oldest);
    const folder = this.folder(cwd);
    if (!folder) return;
    try {
      const file = join(folder, 'test-times.json');
      mkdirSync(folder, { recursive: true, mode: 0o700 });
      writeFileSync(`${file}.tmp`, JSON.stringify([...times].map(([hash, time]) => [hash, time.seconds, time.endedAt])), { mode: 0o600 });
      renameSync(`${file}.tmp`, file);
    } catch {
      // Only the next start does not know it: a full disk must not stop the agent.
    }
  }

  forget(cwd: string): void {
    this.known.delete(cwd);
  }

  private of(cwd: string): Map<string, Time> {
    let times = this.known.get(cwd);
    if (!times) {
      times = new Map(this.saved(cwd));
      this.known.set(cwd, times);
    }
    return times;
  }

  private saved(cwd: string): [string, Time][] {
    const folder = this.folder(cwd);
    if (!folder) return [];
    try {
      const saved: unknown = JSON.parse(readFileSync(join(folder, 'test-times.json'), 'utf8'));
      if (!Array.isArray(saved)) return [];
      return saved.flatMap((item: unknown): [string, Time][] => {
        const [hash, seconds, endedAt] = Array.isArray(item) ? item as unknown[] : [];
        return typeof hash === 'string' && Number.isFinite(seconds) && Number.isFinite(endedAt)
          ? [[hash, { seconds: seconds as number, endedAt: endedAt as number }]] : [];
      });
    } catch {
      return [];
    }
  }
}
