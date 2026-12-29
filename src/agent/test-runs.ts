/**
 * @module agent/test-runs
 * The tests among an agent's commands: how many passed and failed, and how long the same run took the last time.
 *
 * Both are read from what is there already, the command and what it wrote. When that is not clear, nothing is said.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { TestCounts } from './conversation-types.js';

/** Options that change how tests run or are told, not which ones: runs that differ only in these count as the same. */
const SAME_TESTS = /^(?:--(?:max-?workers|workers|reporter|output|silent|color|no-color|bail|verbose)|-j|-q|-v)(?:=|$)/i;
/** Of those, the ones that take the next word as their value. */
const TAKES_VALUE = /^(?:--(?:max-?workers|workers|reporter|output)|-j)$/i;
/** What only moves around or looks at the output, and takes no time worth telling. */
const QUICK = new Set([
  'cd', 'echo', 'printf', 'tail', 'head', 'grep', 'rg', 'cat', 'ls', 'sed', 'awk', 'tee', 'wc', 'sort', 'uniq', 'cut', 'tr', 'jq', 'find', 'diff',
  'mkdir', 'rm', 'cp', 'mv', 'ln', 'touch', 'chmod', 'mktemp', 'date', 'pwd', 'git', 'gh', 'python', 'python3', 'ps', 'pgrep', 'pkill', 'ss', 'free', 'uptime', 'nproc',
  'true', 'false', 'export', 'set', 'unset', 'local', 'trap', 'test', '[', '[[', 'for', 'while', 'until', 'if', 'elif', 'case', 'esac', 'done', 'fi', '}', 'wait', 'exit', 'return', 'break', 'continue', 'function',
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

/** Without what stands before the program itself: `CI=1 timeout 60 npx vitest` runs vitest. */
function program(words: string[]): string[] {
  let rest = words;
  for (;;) {
    const [first = '', second = ''] = rest;
    if (/^\w+=/.test(first) || ['do', 'then', 'else', '{', '!', 'time', 'command', 'env', 'npx', 'bunx', 'exec', 'nohup'].includes(first)) rest = rest.slice(1);
    else if (first === '-u' || first === 'timeout') rest = rest.slice(2);
    else if (/^python3?$/.test(first) && second === '-m') rest = rest.slice(2);
    else return rest;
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
    case 'jest': case 'pytest': return !words.some((word) => ['--version', '--help'].includes(word));
    case 'node': return words.includes('--test');
    case 'cargo': case 'go': return first === 'test';
    default: return false;
  }
}

/** Says which tests a command runs, the same for every run of them; undefined when it runs none. */
export function testCommand(command: string): string | undefined {
  const parts = commandParts(command).map(program).filter((words) => words.length > 0);
  if (!parts.some(runsTests)) return undefined;
  const folder = parts.filter(([name]) => name === 'cd').at(-1)?.[1]?.split(/[\\/]/).filter(Boolean).at(-1);
  // What else it does takes its time too, so a build before the tests makes it another run.
  const work = parts.filter(([name]) => !QUICK.has(name!)).map((words) => words
    .filter((word, index) => !SAME_TESTS.test(word) && !TAKES_VALUE.test(words[index - 1] ?? '')).join(' '));
  return [...(folder ? [`in ${folder}`] : []), ...work].join(' && ').slice(0, 500);
}

const WORDS = '(?:failed|passed|skipped|deselected|xfailed|xpassed|warnings?|errors?)';
const count = (text: string, word: string) => Number(new RegExp(`(\\d+) ${word}`).exec(text)?.[1] ?? 0);

/** How the tests came out, by the summaries their programs write; several are added up. */
export function testCounts(output: string): TestCounts | undefined {
  let passed = 0;
  let failed = 0;
  const seen = new Set<string>();
  for (const line of output.split('\n')) {
    const vitestOrJest = /^\s*Tests:?\s+(?:\d+ \w+(?:,| \|)? ?)+/.test(line);
    const playwright = /^\s{2,}\d+ (?:passed|failed)(?: \([\d.]+(?:ms|s|m|h)\))?\s*$/.test(line);
    const pytest = new RegExp(`^(?:=+ )?(?:\\d+ ${WORDS}(?:, )?)+ in [\\d.]+s`).test(line);
    const node = /^(?:#|ℹ) (pass|fail) (\d+)\s*$/.exec(line);
    const cargo = /^test result: \w+\. \d+ passed; \d+ failed;/.test(line);
    if (node) {
      if (node[1] === 'pass') passed += Number(node[2]);
      else failed += Number(node[2]);
      continue;
    }
    if (!vitestOrJest && !playwright && !pytest && !cargo) continue;
    // The same summary again is the same run told twice, or run twice. Adding it up would say too much.
    if (!cargo && count(line, 'passed')) {
      if (seen.has(line)) return undefined;
      seen.add(line);
    }
    passed += count(line, 'passed');
    failed += count(line, 'failed') + (pytest ? count(line, 'errors?') : 0);
  }
  return passed || failed ? { passed, failed } : undefined;
}

const MAX_TIMES = 200;

/** How long each run of tests took the last time, per workspace. Kept with the output of its chats, and gone with it. */
export class TestTimes {
  private readonly known = new Map<string, Map<string, number>>();

  constructor(private readonly folder: (cwd: string) => string | undefined) {}

  last(cwd: string, command: string): number | undefined {
    return this.of(cwd).get(command);
  }

  took(cwd: string, command: string, seconds: number): void {
    const times = this.of(cwd);
    if (times.get(command) === seconds) return;
    // The newest are at the end, so the oldest go first.
    times.delete(command);
    times.set(command, seconds);
    for (const oldest of [...times.keys()].slice(0, Math.max(0, times.size - MAX_TIMES))) times.delete(oldest);
    const folder = this.folder(cwd);
    if (!folder) return;
    try {
      const file = join(folder, 'test-times.json');
      mkdirSync(folder, { recursive: true, mode: 0o700 });
      writeFileSync(`${file}.tmp`, JSON.stringify([...times]), { mode: 0o600 });
      renameSync(`${file}.tmp`, file);
    } catch {
      // Only the next start does not know it: a full disk must not stop the agent.
    }
  }

  forget(cwd: string): void {
    this.known.delete(cwd);
  }

  private of(cwd: string): Map<string, number> {
    let times = this.known.get(cwd);
    if (!times) {
      times = new Map(this.saved(cwd));
      this.known.set(cwd, times);
    }
    return times;
  }

  private saved(cwd: string): [string, number][] {
    const folder = this.folder(cwd);
    if (!folder) return [];
    try {
      const saved: unknown = JSON.parse(readFileSync(join(folder, 'test-times.json'), 'utf8'));
      return Array.isArray(saved) ? saved.filter((item): item is [string, number] =>
        Array.isArray(item) && typeof item[0] === 'string' && typeof item[1] === 'number' && Number.isFinite(item[1])) : [];
    } catch {
      return [];
    }
  }
}
