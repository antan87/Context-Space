/**
 * @module utils/workspace-folders
 * Branch names with "/" (feat/x) put a workspace in a subfolder (workspaces/feat/x). Listing the
 * workspaces folder then shows "feat" as if it were a workspace. This explains the group folder.
 */

import * as path from 'node:path';

/**
 * Explains the group folders above any workspace nested in the workspaces folder, or returns
 * undefined when every workspace sits directly in it.
 */
export function groupFolderNote(workspacesDir: string, workspacePaths: string[]): string | undefined {
  const groups = new Set<string>();
  for (const workspacePath of workspacePaths) {
    const relative = path.relative(workspacesDir, workspacePath);
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) continue;
    const parts = relative.split(path.sep);
    if (parts.length > 1) groups.add(parts[0]!);
  }
  if (groups.size === 0) return undefined;
  const names = [...groups].sort().map((group) => `${group}/`).join(', ');
  return `${names} ${groups.size === 1 ? 'is a folder' : 'are folders'} for branch names with "/", not ${groups.size === 1 ? 'a workspace' : 'workspaces'}.`;
}
