import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { execa } from 'execa';
import { afterEach, beforeEach, expect, it } from 'vitest';

// The built CLI: `knowledge add --help` names both limits up front, so a first add is not refused for its length.
let root: string;
const cli = path.resolve('dist/index.js');
beforeEach(async () => { root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cs-knowledge-help-'))); });
afterEach(async () => { await fs.rm(root, { recursive: true, force: true }); });

it('ctxspace knowledge add --help states the title and message limits in its description', { timeout: 120_000 }, async () => {
  const result = await execa(process.execPath, [cli, 'knowledge', 'add', '--help'], {
    cwd: root, reject: false, env: { CONTEXTSPACE_HOME: path.join(root, 'profile'), NEXUSFLOW_HOME: path.join(root, 'profile') },
  });
  expect(result.exitCode).toBe(0);
  // Commander wraps the description to the terminal width.
  expect(result.stdout.replace(/\s+/g, ' ')).toContain('Limits: title at most 60 characters (one line), message at most 300 characters.');
});
