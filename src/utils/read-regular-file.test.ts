import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { execa } from 'execa';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { readRegularFile } from './fs-safety.js';

let root: string;
beforeEach(async () => { root = await fs.mkdtemp(path.join(os.tmpdir(), 'nexusflow-regular-')); });
afterEach(() => fs.rm(root, { recursive: true, force: true }));

it('reads a plain file, and nothing else', async () => {
  const at = (name: string) => path.join(root, name);
  await fs.writeFile(at('file'), 'hello');
  await fs.mkdir(at('folder'));
  expect((await readRegularFile(at('file')))?.bytes.toString()).toBe('hello');
  expect(await readRegularFile(at('missing'))).toBeNull();
  expect(await readRegularFile(at('folder'))).toBeNull();
  expect(await readRegularFile(at('file/below'))).toBeNull();
  if (process.platform === 'win32') return; // links and pipes need rights there that a test may not have
  await fs.chmod(at('file'), 0o755);
  expect((await readRegularFile(at('file')))!.mode & 0o777).toBe(0o755);
  await fs.symlink(at('file'), at('link'));
  expect(await readRegularFile(at('link'))).toBeNull();
  // A pipe nobody writes to would hold up an ordinary read for ever.
  await execa('mkfifo', [at('pipe')]);
  expect(await readRegularFile(at('pipe'))).toBeNull();
});
