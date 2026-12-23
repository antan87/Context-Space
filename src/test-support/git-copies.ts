import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll } from 'vitest';

/**
 * Git folders that are built once per test file and copied for each test. Building a remote with a few clones starts
 * about twenty Git processes, which takes seconds on Windows; copying the result starts none.
 */
const built = new Map<string, Promise<string>>();

afterAll(async () => {
  for (const folder of built.values()) await fs.rm(await folder, { recursive: true, force: true, maxRetries: 5 }).catch(() => {});
  built.clear();
});

/**
 * Copies Git folders to where a test wants them.
 *
 * @param key   - Names what `build` makes. The same key gives a copy of the same folders.
 * @param build - Makes the folders inside the folder it is given.
 * @param to    - Where each of those folders goes: its name there, and the full path of the copy.
 */
export async function copyGitFolders(key: string, build: (folder: string) => Promise<void>, to: Record<string, string>): Promise<void> {
  if (!built.has(key)) {
    built.set(key, (async () => {
      const folder = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cs-git-copies-')));
      await build(folder);
      return folder;
    })());
  }
  const folder = await built.get(key)!;
  const places = Object.entries(to).map(([name, target]): [string, string] => [path.join(folder, name), target]);
  await Promise.all(places.map(async ([source, target]) => {
    await fs.cp(source, target, {
      recursive: true, preserveTimestamps: true,
      // Git's example hooks are most of the files in a small repository, and Git never runs them.
      filter: (file) => !file.endsWith('.sample'),
    });
    await pointToCopies(target, places);
  }));
}

/** Git keeps full paths: a clone's remote in `config`, and both ends of a worktree in `.git` and `gitdir`. */
async function pointToCopies(folder: string, places: [string, string][]): Promise<void> {
  for (const entry of await fs.readdir(folder, { withFileTypes: true })) {
    const file = path.join(folder, entry.name);
    if (entry.isDirectory()) {
      if (!['objects', 'refs', 'logs', 'hooks'].includes(entry.name)) await pointToCopies(file, places);
    } else if (['config', '.git', 'gitdir'].includes(entry.name)) {
      const text = await fs.readFile(file, 'utf8');
      // On Windows a path is written with slashes, or with each backslash doubled.
      const styles = [(value: string) => value.replaceAll('\\', '/'), (value: string) => value.replaceAll('\\', '\\\\'), (value: string) => value];
      const next = places.reduce((all, [source, target]) => styles.reduce((now, style) => now.replaceAll(style(source), style(target)), all), text);
      if (next === text) continue;
      // Git hides a worktree's `.git` on Windows, and Windows refuses to write over a hidden file.
      await fs.rm(file);
      await fs.writeFile(file, next);
    }
  }
}
