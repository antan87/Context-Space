import type { Dirent } from 'node:fs';

export const PORTABLE_SKILL_SUPPORT_DIRECTORIES: ReadonlySet<string> = new Set(['scripts', 'references', 'assets', 'agents']);

export function isSkillLicenseOrNoticeName(name: string): boolean {
  return /^(?:licen[cs]e|notice)(?:\.(?:txt|md))?$/i.test(name);
}

export function findUnexpectedSkillRootEntry(entries: Dirent[]): Dirent | undefined {
  // Links are checked separately so they remain fatal in materialization.
  return entries.find((entry) => !entry.isSymbolicLink()
    && !(entry.isFile() && (entry.name === 'SKILL.md' || isSkillLicenseOrNoticeName(entry.name)))
    && !(entry.isDirectory() && PORTABLE_SKILL_SUPPORT_DIRECTORIES.has(entry.name)));
}

export function skippedSkillMessage(id: string, entryName: string): string {
  return `Skipped skill "${id}": unexpected top-level "${entryName}". Move it into references/ or assets/.`;
}
