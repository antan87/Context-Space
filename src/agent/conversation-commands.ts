import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { AvailableCommand } from '@agentclientprotocol/sdk/unstable';
import { parseSkillMarkdown } from '../resources/skills-catalog.js';
import { HARNESSES } from '../harnesses/registry.js';
import { CHAT_HARNESSES, type ConversationAgent } from './acp/catalogue.js';
import type { ConversationCommand } from './conversation-types.js';

const normalize = (description: string) =>
  description.replace(/\s*\((?:project|user|plugin)\)$/, '').replace(/\s+/g, ' ').trim();

export async function readWorkspaceSkillDescriptions(cwd: string, agent: ConversationAgent): Promise<Map<string, string[]>> {
  const root = join(cwd, HARNESSES[agent].skills.workspaceFolder);
  const dirs = await readdir(root).catch(() => []);
  const skills = await Promise.all(dirs.map(async (dir) => {
    const raw = await readFile(join(root, dir, 'SKILL.md'), 'utf8').catch(() => '');
    const { metadata } = parseSkillMarkdown(raw);
    const extra = metadata.metadata as Record<string, unknown> | undefined;
    const descriptions = [metadata.description, extra?.['short-description']]
      .filter((description): description is string => typeof description === 'string').map(normalize);
    return [dir, descriptions] as const;
  }));
  return new Map(skills.filter(([, descriptions]) => descriptions.length > 0));
}

export function classifyConversationCommands(
  commands: AvailableCommand[],
  agent: ConversationAgent,
  workspace: Map<string, string[]>,
): ConversationCommand[] {
  const { skillPrefix } = CHAT_HARNESSES[agent];
  const rows = new Map<string, { name: string; command: ConversationCommand }>();
  for (const { name: raw, description, _meta } of commands) {
    if (typeof raw !== 'string' || typeof description !== 'string') continue;
    const name = raw.replace(/^[/\$]/, '');
    if (!name) continue;
    const plugin = name.includes(':') || /\(plugin\)$/.test(description) || _meta?.kind === 'plugin';
    // Claude sometimes advertises an identical workspace and user skill as a
    // single command tagged "(user)". The matching installed skill owns that row.
    const skill = !plugin && (skillPrefix === '/' || raw.startsWith(skillPrefix))
      && workspace.get(name)?.includes(normalize(description));
    const kind = skill ? 'workspace' : plugin ? 'plugin' : 'command';
    const invocation = `${raw.startsWith('$') ? '$' : '/'}${name}`;
    const key = kind === 'workspace' ? `${kind}:${name}` : `${kind}:${invocation}:${description}`;
    rows.set(key, { name: name.split(':').at(-1)!, command: { invocation, description: normalize(description), kind, clash: false } });
  }
  const counts = new Map<string, number>();
  for (const { name } of rows.values()) counts.set(name, (counts.get(name) ?? 0) + 1);
  return [...rows.values()].map(({ name, command }) => ({ ...command, clash: counts.get(name)! > 1 }));
}
