/**
 * @module shared/global-skills
 * The skills each AI tool loads in every workspace, with an estimate of the tokens they take.
 */
import type { HarnessId } from './harness-ids.js';

export type GlobalSkillSource = 'builtin' | 'personal' | 'account' | 'plugin' | 'linked';

export interface GlobalSkill {
  harness: HarnessId;
  name: string;
  source: GlobalSkillSource;
  /** The plugin it came with. */
  plugin?: string;
  /** Its name and description: what a tool can have in every session. */
  indexTokens: number;
  /** The whole SKILL.md: what it takes when the skill is opened. Includes the name and description. */
  fullTokens: number;
}

export interface GlobalSkillsReport {
  /** One entry per file, so a tool with two files of one name has two. */
  skills: GlobalSkill[];
  /** The tools whose global skill folders the app knows. For any other tool, "none found" would be a guess. */
  known: HarnessId[];
  /** Skills in ContextSpace's own library, which can be given to a workspace. */
  library: number;
}

/** A token is about four bytes. Only the tool itself knows the real number. */
export const estimateTokens = (bytes: number): number => Math.ceil(bytes / 4);
