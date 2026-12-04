import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { globby } from 'globby';

/** A Python source file plus a project or test marker at the repository root. */
export async function findPythonTestMarker(repoPath: string): Promise<string | undefined> {
  const entries = await fs.readdir(repoPath, { withFileTypes: true }).catch(() => []);
  const files = entries?.filter((entry) => entry.isFile()).map((entry) => entry.name) ?? [];
  const marker = ['pytest.ini', 'pyproject.toml', 'setup.cfg', 'conftest.py'].find((name) => files.includes(name))
    ?? files.filter((name) => /^requirements.*\.txt$/.test(name)).sort()[0]
    ?? (entries?.some((entry) => entry.name === 'tests' && entry.isDirectory()) ? 'tests/' : undefined);
  if (!marker) return undefined;
  if (files.some((file) => file.endsWith('.py'))) return marker;

  const sources = await globby('**/*.py', {
    cwd: repoPath,
    ignore: ['**/node_modules/**', '**/bin/**', '**/obj/**', '**/dist/**', '**/out/**', '**/.git/**'],
    followSymbolicLinks: false,
  }).catch(() => []);
  return sources.length ? marker : undefined;
}
