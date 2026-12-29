/**
 * @module core/skills/global-skills
 * Counts the skills each AI tool loads in every workspace. The folders come from the registry (`skills.globalRoots`) and
 * from the plugins a tool says are on. Skills of one workspace are never in them.
 */
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { movedHome, pluginSkillRoots } from '../../harnesses/plugin-skill-roots.js';
import { HARNESS_SKILL_SOURCES } from '../../harnesses/harness-skill-sources.js';
import { getUserSkillsDir, parseSkillMarkdown } from '../../resources/skills-catalog.js';
import { estimateTokens, type GlobalSkill, type GlobalSkillsReport, type GlobalSkillSource } from '../../shared/global-skills.js';
import { HARNESS_IDS, type HarnessId } from '../../shared/harness-ids.js';

const DEFAULT_MAX_DEPTH = 3;
const SKIPPED = new Set(['node_modules', '.git', '.trash']);

interface Found {
  file: string;
  /** From the root, with forward slashes. */
  at: string;
  linked: boolean;
}

/** A linked skill counts, because the tools load it, but a linked folder of skills is not searched: it could lead anywhere. */
async function findSkills(root: string, maxDepth: number, dir = root, depth = 1): Promise<Found[]> {
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
  const found: Found[] = [];
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const linked = entry.isSymbolicLink();
    if ((!entry.isDirectory() && !linked) || SKIPPED.has(entry.name)) continue;
    const child = path.join(dir, entry.name);
    const file = path.join(child, 'SKILL.md');
    if (await fs.stat(file).then((stat) => stat.isFile(), () => false)) {
      found.push({ file, at: path.relative(root, child).split(path.sep).join('/'), linked });
      // What lies in a skill belongs to it, unless the folder is a plugin's whole `skills` with one skill of its own.
      if (entry.name !== 'skills') continue;
    }
    if (!linked && depth < maxDepth) found.push(...await findSkills(root, maxDepth, child, depth + 1));
  }
  return found;
}

function sourceOf(root: string, { at, linked }: Found): { source: GlobalSkillSource; plugin?: string } {
  if (linked) return { source: 'linked' };
  if (root.endsWith('/plugins')) return { source: 'plugin', plugin: at.split('/')[0]! };
  if (root.includes('/builtin/') || at.startsWith('.system/')) return { source: 'builtin' };
  return { source: at.startsWith('synced/') ? 'account' : 'personal' };
}

const bytes = (value: unknown) => (typeof value === 'string' ? Buffer.byteLength(value) : 0);

async function measure(file: string): Promise<Pick<GlobalSkill, 'name' | 'indexTokens' | 'fullTokens'> | null> {
  const raw = await fs.readFile(file, 'utf8').catch(() => null);
  if (raw === null) return null;
  const { name: own, description } = parseSkillMarkdown(raw).metadata;
  const name = typeof own === 'string' && own.trim() ? own.trim() : path.basename(path.dirname(file));
  return { name, indexTokens: estimateTokens(bytes(name) + bytes(description)), fullTokens: estimateTokens(Buffer.byteLength(raw)) };
}

async function skillsOf(harness: HarnessId, home: string, env: NodeJS.ProcessEnv): Promise<GlobalSkill[]> {
  const { roots, maxDepth = DEFAULT_MAX_DEPTH } = HARNESS_SKILL_SOURCES[harness];
  const files: (Found & { source: GlobalSkillSource; plugin?: string })[] = [];
  const builtin = new Set<string>();
  for (const root of roots) {
    for (const found of await findSkills(movedHome(harness, root, env).replace(/^~(?=\/)/, home), maxDepth)) {
      const source = sourceOf(root, found);
      // A tool can keep its own skills once for its app and once for its terminal version. They are the same ones.
      if (source.source === 'builtin') {
        if (builtin.has(found.at)) continue;
        builtin.add(found.at);
      }
      files.push({ ...found, ...source });
    }
  }
  for (const { plugin, dir } of await pluginSkillRoots(harness, home, env)) {
    files.push(...(await findSkills(dir, maxDepth)).map((found) => ({ ...found, source: 'plugin' as const, ...(plugin ? { plugin } : {}) })));
  }
  const skills = await Promise.all(files.map(async ({ file, source, plugin }) => {
    const size = await measure(file);
    return size && { harness, ...size, source, ...(plugin ? { plugin } : {}) };
  }));
  return skills.filter((skill) => skill !== null);
}

export async function readGlobalSkills(home = os.homedir(), env = process.env, library = getUserSkillsDir()): Promise<GlobalSkillsReport> {
  const known = HARNESS_IDS.filter((id) => HARNESS_SKILL_SOURCES[id].roots.length > 0);
  const [own, ...skills] = await Promise.all([findSkills(library, 1), ...known.map((id) => skillsOf(id, home, env))]);
  return { known, skills: skills.flat(), library: own.length };
}
