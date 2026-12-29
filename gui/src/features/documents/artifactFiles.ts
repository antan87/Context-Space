import type { KeyboardEvent } from 'react';
import { KNOWLEDGE_FILE } from '../../lib/brand.js';

const assistantTitles = new Map([
  ['agents.md', 'AI instructions'],
  ['claude.md', 'AI instructions'],
  ['gemini.md', 'AI instructions for Gemini'],
]);

function pathParts(path: string) {
  return path.trim().replace(/\\/g, '/').toLowerCase().split('/').filter(part => part && part !== '.');
}

function assistantRole(path: string, repository = false): string | undefined {
  const parts = pathParts(path);
  const [root = '', subfolder = ''] = parts;
  const name = parts.at(-1) ?? '';
  if (!repository && parts.length === 1) {
    if (name === 'plan.md') return 'Plan';
    if (name === KNOWLEDGE_FILE.toLowerCase()) return 'Knowledge';
  }
  if (parts.length === 1) return assistantTitles.get(name);
  if (parts.length === 2 && root === '.github' && name === 'copilot-instructions.md') {
    return 'AI instructions for Copilot';
  }
  if (name === 'skill.md' && parts.slice(0, -1).includes('skills')) return 'Skill instructions';
  if (['.claude', '.agents', '.gemini', '.codex', '.cursor'].includes(root)
    || (parts.length > 2 && root === '.github' && ['instructions', 'agents'].includes(subfolder))) {
    return 'AI instructions';
  }
}

export function isSkillCopy(path: string): boolean {
  const [root, folder] = pathParts(path);
  return folder === 'skills' && ['.agents', '.claude', '.codex', '.cursor', '.gemini', '.github', '.agent', '.antigravity', '.pi', '.windsurf', '.opencode'].includes(root ?? '');
}

export function isAiArtifact(path: string, repository = false): boolean {
  return assistantRole(path, repository) !== undefined;
}

export function artifactTitle(path: string, title: string, workspaceNames: readonly (string | undefined)[], repository = false): string {
  const role = assistantRole(path, repository);
  const filename = path.replace(/\\/g, '/').split('/').filter(Boolean).at(-1) ?? path;
  const fallback = filename.replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' ').trim();
  const label = title.trim() || (fallback ? fallback[0]!.toUpperCase() + fallback.slice(1) : filename);
  if (!role) return label;
  if (!repository && pathParts(path).length === 1
    && ['Plan', 'Knowledge', 'AI instructions'].includes(role)) return role;
  const heading = title.trim().toLowerCase();
  const matchesWorkspace = workspaceNames.some(name => {
    const identity = name?.trim().toLowerCase();
    return identity && (heading === identity || (role === 'Knowledge' && heading === `workspace knowledge — ${identity}`));
  });
  return matchesWorkspace ? role : label;
}

/** Arrow Up and Down move between the rows of an Artifacts list, into and out of the folded "For the AI" group. */
export function handleArtifactListKeys(event: KeyboardEvent<HTMLElement>) {
  if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
  const direction = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
  if (!direction) return;
  const rows = [...event.currentTarget.querySelectorAll<HTMLButtonElement>(
    'button[data-doc-path], button[data-doc-nav-path], button[data-artifact-fold]',
  )].filter(button => !button.disabled && button.getClientRects().length > 0);
  const index = rows.indexOf(event.target as HTMLButtonElement);
  if (index < 0 || !rows[index + direction]) return;
  event.preventDefault();
  rows[index + direction].focus();
}
