/**
 * @module harnesses/plugin-skill-roots
 * The skill folders of the plugins that are installed and switched on. A tool's plugin folder also holds caches, old
 * versions and whole marketplaces, so its own records say what counts, never what lies on the disk.
 */
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { parse as parseToml } from 'smol-toml';
import type { HarnessId } from '../shared/harness-ids.js';

export interface PluginSkillRoot {
  /** Left out when the tool only has a made-up id for it. */
  plugin?: string;
  /** Holds one folder per skill. It may not exist: many plugins have no skills. */
  dir: string;
}

type Env = Readonly<Record<string, string | undefined>>;
type Fields = Record<string, unknown>;

const fields = (value: unknown): Fields => (value && typeof value === 'object' && !Array.isArray(value) ? value as Fields : {});

/** A missing or broken file reads as empty. */
async function read(file: string, parse: (text: string) => unknown = JSON.parse): Promise<Fields> {
  try {
    return fields(parse(await fs.readFile(file, 'utf8')));
  } catch {
    return {};
  }
}

async function folders(dir: string): Promise<string[]> {
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
  return entries.filter((entry) => entry.isDirectory() && !entry.name.startsWith('.')).map((entry) => entry.name).sort();
}

/** The variables that move a tool's own folder. Folders that tools share stay where they are. */
const HOMES: Partial<Record<HarnessId, { folder: string; variable: string }>> = {
  claude: { folder: '~/.claude', variable: 'CLAUDE_CONFIG_DIR' },
  codex: { folder: '~/.codex', variable: 'CODEX_HOME' },
  pi: { folder: '~/.pi/agent', variable: 'PI_CODING_AGENT_DIR' },
};

/** One of a tool's `globalRoots`, in the folder the person moved it to. */
export function movedHome(id: HarnessId, root: string, env: Env): string {
  const own = HOMES[id];
  const moved = own && env[own.variable];
  return moved && root.startsWith(`${own.folder}/`) ? moved + root.slice(own.folder.length) : root;
}

/** Whether a Claude plugin is on while no setting names it. The marketplace's word goes before the plugin's own. */
async function startsOn(plugins: string, key: string, installPath: string): Promise<boolean> {
  const at = key.lastIndexOf('@');
  const market = await read(path.join(plugins, 'marketplaces', key.slice(at + 1), '.claude-plugin', 'marketplace.json'));
  const listed = (Array.isArray(market.plugins) ? market.plugins : []).map(fields).find(({ name }) => name === key.slice(0, at));
  return (listed?.defaultEnabled ?? (await read(path.join(installPath, '.claude-plugin', 'plugin.json'))).defaultEnabled) !== false;
}

async function claude(home: string, env: Env): Promise<PluginSkillRoot[]> {
  const base = env.CLAUDE_CONFIG_DIR || path.join(home, '.claude');
  const plugins = path.join(base, 'plugins');
  const enabled = fields((await read(path.join(base, 'settings.json'))).enabledPlugins);
  const found: PluginSkillRoot[] = [];

  for (const [key, installs] of Object.entries(fields((await read(path.join(plugins, 'installed_plugins.json'))).plugins))) {
    if (enabled[key] === false || !Array.isArray(installs)) continue;
    // An install for one project is not global.
    const install = installs.map(fields).find((each) => each.scope === 'user' && typeof each.installPath === 'string');
    if (!install) continue;
    const installPath = install.installPath as string;
    if (enabled[key] === undefined && !await startsOn(plugins, key, installPath)) continue;
    found.push({ plugin: key.split('@')[0]!, dir: path.join(installPath, 'skills') });
  }

  // Plugins switched on in the person's claude.ai account: synced/<account>/<id>, or <id>~g<n> for a later copy of it.
  for (const account of await folders(path.join(plugins, 'synced'))) {
    const dir = path.join(plugins, 'synced', account);
    const newest = new Map<string, { copy: number; name: string }>();
    for (const name of await folders(dir)) {
      const [id, copy] = name.split('~g') as [string, string | undefined];
      const each = { copy: Number(copy ?? 0), name };
      if (each.copy >= (newest.get(id)?.copy ?? 0)) newest.set(id, each);
    }
    for (const { name } of newest.values()) {
      const plugin = (await read(path.join(dir, name, '.claude-plugin', 'plugin.json'))).name;
      if (typeof plugin === 'string') found.push({ plugin, dir: path.join(dir, name, 'skills') });
    }
  }
  return found;
}

async function codex(home: string, env: Env): Promise<PluginSkillRoot[]> {
  const base = env.CODEX_HOME || path.join(home, '.codex');
  const cache = path.join(base, 'plugins', 'cache');
  const configured = fields((await read(path.join(base, 'config.toml'), parseToml)).plugins);
  const found: PluginSkillRoot[] = [];
  for (const marketplace of await folders(cache)) {
    for (const plugin of await folders(path.join(cache, marketplace))) {
      const dir = path.join(cache, marketplace, plugin);
      const enabled = fields(configured[`${plugin}@${marketplace}`]).enabled;
      // One that came with the person's account is not in the config; Codex leaves this file beside it.
      const fromAccount = enabled === undefined && await fs.access(path.join(dir, '.codex-remote-plugin-install.json')).then(() => true, () => false);
      if (enabled !== true && !fromAccount) continue;
      // An update can leave the old version behind.
      const versions = await Promise.all((await folders(dir)).map(async (name) => ({ name, at: (await fs.stat(path.join(dir, name))).mtimeMs })));
      const version = versions.sort((a, b) => b.at - a.at)[0];
      if (version) found.push({ ...(/^app-[0-9a-f]{16,}$/.test(plugin) ? {} : { plugin }), dir: path.join(dir, version.name, 'skills') });
    }
  }
  return found;
}

/** Antigravity needs no entry: its plugin folder holds only installed ones and is among its `globalRoots`. */
const PLUGIN_SKILL_ROOTS: Partial<Record<HarnessId, (home: string, env: Env) => Promise<PluginSkillRoot[]>>> = { claude, codex };

export async function pluginSkillRoots(id: HarnessId, home: string, env: Env = process.env): Promise<PluginSkillRoot[]> {
  return await PLUGIN_SKILL_ROOTS[id]?.(home, env) ?? [];
}
