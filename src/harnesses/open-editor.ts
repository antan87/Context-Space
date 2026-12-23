/**
 * @module harnesses/open-editor
 * Launches an editor at a workspace, handling two Windows-specific pitfalls:
 * - `shell: true` (required because `code`/`cursor` are `.cmd` shims) does not
 *   escape arguments, so a path containing spaces must be quoted.
 * - VS Code / Cursor discover the worktrees only via the generated
 *   `<name>.code-workspace` file (the root `.gitignore` hides the repo dirs),
 *   so open that file rather than the bare folder when it exists.
 */

import { execa } from 'execa';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';

import { launchWorkspaceTerminal } from './terminal-launch.js';

/** Editors that understand a `.code-workspace` file. */
const WORKSPACE_FILE_EDITORS = new Set(['code', 'code-insiders', 'cursor', 'antigravity', 'windsurf']);

/**
 * Resolves what to actually open: the generated `.code-workspace` file for
 * VS Code-family editors when it exists, otherwise the workspace folder.
 */
export async function resolveEditorTarget(
  editorCommand: string,
  workspacePath: string,
): Promise<string> {
  if (WORKSPACE_FILE_EDITORS.has(editorCommand)) {
    const name = path.basename(workspacePath);
    const workspaceFile = path.join(workspacePath, `${name}.code-workspace`);
    try {
      await fs.access(workspaceFile);
      return workspaceFile;
    } catch {
      // No .code-workspace file — fall back to the folder.
    }
  }
  return workspacePath;
}

/**
 * Opens the workspace in the given editor or shell terminal. Throws if the editor cannot be
 * spawned so callers can surface a manual-open hint.
 */
export async function openInEditor(
  editorCommand: string,
  workspacePath: string,
  filePath?: string,
): Promise<void> {
  if (editorCommand === 'powershell' || editorCommand === 'pwsh') {
    await launchWorkspaceTerminal(workspacePath, { title: 'PowerShell' });
    return;
  }
  if (editorCommand === 'cmd') {
    await launchWorkspaceTerminal(workspacePath, { command: 'cmd.exe', title: 'Command Prompt' });
    return;
  }

  const target = filePath
    ? path.resolve(workspacePath, filePath)
    : await resolveEditorTarget(editorCommand, workspacePath);
  const useShell = process.platform === 'win32';
  // With `shell: true` execa does not escape arguments; quote so spaces survive.
  // A double quote (or line break) would end that quoting and let cmd.exe run
  // whatever follows it, and cmd.exe expands %NAME% even inside quotes, so the
  // path would no longer be the one that was checked. Refuse to build the
  // command at all. A lone % (or a pair with spaces between) is not an expansion.
  if (useShell && /["\0\r\n]|%[^%\s]+%/.test(target)) {
    throw new Error('Refusing to launch the editor: the path contains characters that are unsafe for the Windows shell.');
  }
  const arg = useShell ? `"${target}"` : target;
  await execa(editorCommand, [arg], { stdio: 'ignore', shell: useShell, windowsHide: true });
}
