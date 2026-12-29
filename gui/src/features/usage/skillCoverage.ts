import type { GlobalSkill, GlobalSkillsReport } from '../../../../src/shared/global-skills.js';
import type { HarnessId } from '../../../../src/shared/harness-ids.js';
import type { ToolRow } from './tokenUsage.js';

/** One skill name, with the files that each tool has of it. */
export interface CoveredSkill {
  name: string;
  files: Partial<Record<HarnessId, GlobalSkill[]>>;
  tools: HarnessId[];
  /** The tools do not have the same file: the sizes tell, the text was not compared. */
  differs: boolean;
}

export function coverage(skills: readonly GlobalSkill[]): CoveredSkill[] {
  const byName = new Map<string, Partial<Record<HarnessId, GlobalSkill[]>>>();
  for (const skill of skills) {
    const files = byName.get(skill.name) ?? {};
    (files[skill.harness] ??= []).push(skill);
    byName.set(skill.name, files);
  }
  return [...byName].map(([name, files]) => {
    const tools = Object.keys(files) as HarnessId[];
    // Two equal files in one tool are no difference.
    const sizes = tools.map((tool) => [...new Set(files[tool]!.map((file) => `${file.indexTokens}/${file.fullTokens}`))].sort().join());
    return { name, files, tools, differs: new Set(sizes).size > 1 };
  });
}

export type SkillFilter = 'all' | 'shared' | 'one' | 'differs' | 'every';

/** `tools` is how many tools can have skills here at all. */
export function matches(skill: CoveredSkill, filter: SkillFilter, tools: number): boolean {
  if (filter === 'shared') return skill.tools.length > 1;
  if (filter === 'one') return skill.tools.length === 1;
  if (filter === 'every') return tools > 1 && skill.tools.length === tools;
  return filter === 'all' || skill.differs;
}

/** Every skill is in exactly one group. Those of different sizes come first in it. */
export function skillGroups(skills: readonly CoveredSkill[], columns: readonly ToolRow[]): { key: string; title: string; skills: CoveredSkill[] }[] {
  const inOrder = [...skills].sort((a, b) => Number(b.differs) - Number(a.differs) || a.name.localeCompare(b.name));
  return [
    { key: 'shared', title: 'In more than one tool', skills: inOrder.filter((skill) => skill.tools.length > 1) },
    ...columns.map(({ id, name }) => ({ key: id as string, title: `Only in ${name}`, skills: inOrder.filter((skill) => skill.tools.length === 1 && skill.tools[0] === id) })),
  ].filter((group) => group.skills.length > 0);
}

export const uniqueSkills = (report: GlobalSkillsReport) => new Set(report.skills.map((skill) => skill.name)).size;
