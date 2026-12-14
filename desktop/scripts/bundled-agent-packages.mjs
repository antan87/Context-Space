// Identifies and removes platform-specific bundled Claude Code and Codex binary
// packages from a staged desktop backend node_modules tree.
// The JS SDK packages (@anthropic-ai/claude-agent-sdk, @openai/codex,
// @openai/codex-sdk) and all other optional/native dependencies (such as
// node-pty) are kept intact.
import { lstatSync, readdirSync, rmSync } from 'node:fs';
import path from 'node:path';

export const BUNDLED_AGENT_PACKAGE_PATTERNS = [
  /^@anthropic-ai\/claude-agent-sdk-(?:linux|darwin|win32)-/,
  /^@openai\/codex-(?:linux|darwin|win32)-/,
];

/**
 * @param {string} packageName
 * @returns {boolean}
 */
export function isBundledAgentPackage(packageName) {
  return BUNDLED_AGENT_PACKAGE_PATTERNS.some((pattern) => pattern.test(packageName));
}

/**
 * Finds all bundled Claude/Codex platform binary packages inside a node_modules
 * tree, including nested node_modules folders, without following symlinks.
 *
 * @param {string} nodeModulesDir
 * @returns {Array<{ packageName: string, fullPath: string, relativePath: string }>}
 */
export function findBundledAgentPackages(nodeModulesDir) {
  /** @type {Array<{ packageName: string, fullPath: string, relativePath: string }>} */
  const found = [];

  /** @param {string} dir */
  const isDirectory = (dir) => {
    try {
      return lstatSync(dir).isDirectory();
    } catch (error) {
      if (error.code === 'ENOENT') return false;
      throw error;
    }
  };

  /** @param {string} currentNodeModules */
  const walkNodeModules = (currentNodeModules) => {
    const entries = readdirSync(currentNodeModules, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (entry.name.startsWith('.')) continue;

      const entryPath = path.join(currentNodeModules, entry.name);
      if (entry.name.startsWith('@')) {
        const scopedEntries = readdirSync(entryPath, { withFileTypes: true });
        for (const pkg of scopedEntries) {
          if (!pkg.isDirectory() && !pkg.isSymbolicLink()) continue;
          const packageName = `${entry.name}/${pkg.name}`;
          const fullPath = path.join(entryPath, pkg.name);
          if (isBundledAgentPackage(packageName)) {
            found.push({
              packageName,
              fullPath,
              relativePath: path.relative(nodeModulesDir, fullPath).replaceAll('\\', '/'),
            });
            continue;
          }
          if (!pkg.isDirectory()) continue;
          const nested = path.join(fullPath, 'node_modules');
          if (isDirectory(nested)) {
            walkNodeModules(nested);
          }
        }
      } else {
        const nested = path.join(entryPath, 'node_modules');
        if (isDirectory(nested)) {
          walkNodeModules(nested);
        }
      }
    }
  };

  if (isDirectory(nodeModulesDir)) walkNodeModules(nodeModulesDir);
  return found.sort((a, b) => a.relativePath.localeCompare(b.relativePath));
}

/**
 * Deletes every bundled Claude/Codex platform binary package found under
 * `nodeModulesDir` and returns the list of removed entries.
 *
 * @param {string} nodeModulesDir
 * @returns {Array<{ packageName: string, fullPath: string, relativePath: string }>}
 */
export function pruneBundledAgentPackages(nodeModulesDir) {
  const matches = findBundledAgentPackages(nodeModulesDir);
  for (const match of matches) {
    rmSync(match.fullPath, { recursive: true, force: true });
  }
  return matches;
}
