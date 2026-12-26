/**
 * @module core/sessions/session-ownership
 * Whether a session was recorded inside a workspace. Starting a tool on a session depends on it, so only the folder the
 * tool itself recorded counts, compared as real paths.
 */

import * as fs from 'node:fs/promises';
import * as path from 'node:path';

/**
 * Compare already-canonical paths without weakening case rules on POSIX.
 * Windows drive paths are case-insensitive; POSIX paths remain case-sensitive.
 */
export function isCanonicalPathWithin(
  rootPath: string,
  candidatePath: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  const pathApi = platform === 'win32' ? path.win32 : path.posix;
  const normalize = (value: string) => {
    const resolved = pathApi.resolve(value);
    return platform === 'win32' ? resolved.toLowerCase() : resolved;
  };
  const root = normalize(rootPath);
  const candidate = normalize(candidatePath);
  const relative = pathApi.relative(root, candidate);
  return relative === ''
    || (relative !== '..'
      && !relative.startsWith(`..${pathApi.sep}`)
      && !pathApi.isAbsolute(relative));
}

/** The real paths of the folders that exist. */
export async function realRoots(candidates: readonly string[]): Promise<string[]> {
  const roots = await Promise.all(candidates.map((candidate) => fs.realpath(candidate).catch(() => null)));
  return roots.filter((root): root is string => root !== null);
}

/** Whether a recorded folder exists and lies inside one of the real roots. */
export async function isRecordedInside(roots: readonly string[], recordedCwd: unknown, platform: NodeJS.Platform): Promise<boolean> {
  const pathApi = platform === 'win32' ? path.win32 : path.posix;
  if (typeof recordedCwd !== 'string' || !pathApi.isAbsolute(recordedCwd)) return false;
  const canonicalCwd = await fs.realpath(recordedCwd).catch(() => null);
  return canonicalCwd !== null && roots.some((root) => isCanonicalPathWithin(root, canonicalCwd, platform));
}
