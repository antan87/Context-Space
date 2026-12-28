/**
 * Gives every test run its own empty home folder, so no test reads or changes the ContextSpace, Git or agent settings of
 * the person who runs it. Runs once, before the test workers start; they inherit what is set here.
 */

import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

/** Each repository a test touched left a folder here, which names the repository it stands for. */
async function repositoriesOf(home: string): Promise<Map<string, string>> {
  const base = path.join(home, '.contextspace', 'base');
  const folders = await fs.readdir(base).catch(() => []);
  return new Map(folders.map((folder) => [folder, path.join(base, folder, 'migrations.json')]));
}

/** What a test left in the person's own home: a repository in the temporary folder is never theirs. */
async function leftBehind(home: string, before: Map<string, string>): Promise<string[]> {
  const temporary = await fs.realpath(os.tmpdir());
  const left: string[] = [];
  for (const [folder, record] of await repositoriesOf(home)) {
    if (before.has(folder)) continue;
    const text = await fs.readFile(record, 'utf8').catch(() => '{}');
    const repository = String((JSON.parse(text) as { identity?: { value?: unknown } }).identity?.value ?? '');
    if ([temporary, os.tmpdir()].some((root) => repository.startsWith(root + path.sep))) left.push(repository);
  }
  return left;
}

export default async function setup(): Promise<() => Promise<void>> {
  const realHome = os.homedir();
  const before = await repositoriesOf(realHome);
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'contextspace-test-home-'));
  // Git tidies up after every commit and fetch, in a process of its own; these repositories do not live long enough to need it.
  await fs.writeFile(path.join(home, '.gitconfig'), '[maintenance]\n\tauto = false\n[gc]\n\tauto = 0\n');
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  // Test files run side by side in this one home folder: a verify in one must not wait for a verify in another.
  process.env.CTXSPACE_TEST_TURN = 'held';
  // These would lead past the home folder: to other settings, and to the agent a run is started from.
  for (const name of [
    'XDG_CONFIG_HOME', 'CONTEXTSPACE_HOME', 'NEXUSFLOW_HOME', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'CLAUDE_CODE_EXECUTABLE', 'CODEX_PATH',
    'CTXSPACE_HARNESS',
  ]) delete process.env[name];
  return async () => {
    await fs.rm(home, { recursive: true, force: true, maxRetries: 5 });
    const left = await leftBehind(realHome, before);
    if (!left.length) return;
    // Vitest reports an error thrown here, and still ends as if all went well.
    process.exitCode = 1;
    throw new Error(`Tests wrote to the real ${path.join(realHome, '.contextspace')}, for example about ${left[0]} (${left.length} in all). Use the home folder the test run was given.`);
  };
}
