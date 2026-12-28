/**
 * @module utils/package-root
 * Locates this package's root directory (the folder containing `package.json`)
 * upward from a module URL. Works identically from `src/...`, `dist/...`, and
 * single-file Rolldown bundles emitted directly under `dist/`.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Walks upward from `fromUrl` until it finds a directory containing `package.json`.
 * Falls back to `fallbackUpLevels` parent directories if none is found.
 */
export function findPackageRoot(fromUrl: string, fallbackUpLevels = 2): string {
  const startDir = path.dirname(fileURLToPath(fromUrl));
  let dir = startDir;
  for (let i = 0; i < 6; i++) {
    if (fs.existsSync(path.join(dir, 'package.json'))) {
      return dir;
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return path.resolve(startDir, ...Array.from({ length: fallbackUpLevels }, () => '..'));
}
