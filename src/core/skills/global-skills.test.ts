import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readGlobalSkills } from './global-skills.js';

let home: string;
beforeEach(async () => { home = await fs.mkdtemp(path.join(os.tmpdir(), 'global-skills-')); });
afterEach(async () => { await fs.rm(home, { recursive: true, force: true }); });

async function write(file: string, text: string) {
  const full = path.join(home, file);
  await fs.mkdir(path.dirname(full), { recursive: true });
  await fs.writeFile(full, text);
}
const skill = (dir: string, name = path.basename(dir), body = '') => write(`${dir}/SKILL.md`, `---\nname: ${name}\ndescription: What it does\n---\n${body}`);
const read = async (env = {}) => {
  const report = await readGlobalSkills(home, env, path.join(home, 'library'));
  return { ...report, names: report.skills.map((each) => `${each.harness} ${each.source} ${each.plugin ? `${each.plugin}:` : ''}${each.name}`).sort() };
};

describe('readGlobalSkills', () => {
  it('estimates the index from name and description, and the whole file apart from it', async () => {
    await write('.claude/skills/one/SKILL.md', `---\nname: one\ndescription: ${'é'.repeat(10)}\n---\n${'x'.repeat(400)}`);
    const { skills } = await read();
    expect(skills).toEqual([{ harness: 'claude', source: 'personal', name: 'one', indexTokens: 6, fullTokens: Math.ceil((4 + 10 + 13 + 20 + 1 + 4 + 400) / 4) }]);
  });

  it('counts a skill without a header by its folder name', async () => {
    await write('.claude/skills/plain/SKILL.md', 'Just text');
    expect((await read()).skills[0]).toMatchObject({ name: 'plain', indexTokens: 2, fullTokens: 3 });
  });

  it('tells where a skill comes from, and leaves out deleted ones and those of a workspace', async () => {
    await skill('.claude/skills/mine');
    await skill('.claude/skills/synced/bucket/docs');
    await skill('.claude/skills/.trash/x/gone');
    await skill('.codex/skills/.system/imagegen');
    await skill('.gemini/config/plugins/gmail/skills/mail');
    await skill('.gemini/config/plugins/android/skills', 'android');
    await skill('.gemini/config/plugins/android/skills/preview');
    await skill('.gemini/config/plugins/android/skills/preview/example');
    await skill('project/.claude/skills/local');
    await skill('library/shared');
    await fs.mkdir(path.join(home, '.pi/agent/skills'), { recursive: true });
    await fs.symlink(path.join(home, 'library/shared'), path.join(home, '.pi/agent/skills/shared'), 'junction');
    const { names, library, known } = await read();
    expect(names).toEqual(['antigravity plugin android:android', 'antigravity plugin android:preview', 'antigravity plugin gmail:mail', 'claude account docs', 'claude personal mine', 'codex builtin imagegen', 'pi linked shared']);
    expect(library).toBe(1);
    expect(known).toEqual(['claude', 'antigravity', 'codex', 'pi']);
  });

  it('counts built-in skills that Antigravity keeps twice only once', async () => {
    for (const app of ['antigravity', 'antigravity-cli']) {
      await skill(`.gemini/${app}/builtin/skills/swarm`);
      await skill(`.gemini/${app}/builtin/skills/native_swarm`, 'swarm');
    }
    expect((await read()).names).toEqual(['antigravity builtin swarm', 'antigravity builtin swarm']);
  });

  it('counts the Claude plugins that are on, and not what else lies in the plugin folder', async () => {
    const cache = '.claude/plugins/cache/market';
    for (const name of ['on', 'off', 'project', 'left-over']) await skill(`${cache}/${name}/1/skills/${name}-skill`);
    await skill('.claude/plugins/marketplaces/market/plugins/shop/skills/shop-skill');
    const install = (name: string, scope = 'user') => [{ scope, installPath: path.join(home, cache, name, '1') }];
    await write('.claude/plugins/installed_plugins.json', JSON.stringify({ plugins: { 'on@market': install('on'), 'off@market': install('off'), 'project@market': install('project', 'project') } }));
    await write('.claude/settings.json', JSON.stringify({ enabledPlugins: { 'on@market': true, 'off@market': false } }));
    for (const [dir, name] of [['id', 'old'], ['id~g2', 'new']]) {
      await write(`.claude/plugins/synced/account/${dir}/.claude-plugin/plugin.json`, '{"name":"design"}');
      await skill(`.claude/plugins/synced/account/${dir}/skills/${name}`);
    }
    expect((await read()).names).toEqual(['claude plugin design:new', 'claude plugin on:on-skill']);
  });

  it('takes a Claude plugin without a setting as on, unless its author or marketplace starts it off', async () => {
    const plugins = '.claude/plugins';
    const names = ['plain', 'quiet', 'chosen', 'listed-off', 'listed-on'];
    for (const name of names) {
      await skill(`${plugins}/cache/market/${name}/1/skills/${name}-skill`);
      const quiet = ['quiet', 'chosen', 'listed-on'].includes(name);
      await write(`${plugins}/cache/market/${name}/1/.claude-plugin/plugin.json`, JSON.stringify({ name, ...(quiet ? { defaultEnabled: false } : {}) }));
    }
    await write(`${plugins}/installed_plugins.json`, JSON.stringify({ plugins: Object.fromEntries(names.map((name) =>
      [`${name}@market`, [{ scope: 'user', installPath: path.join(home, plugins, 'cache/market', name, '1') }]])) }));
    await write(`${plugins}/marketplaces/market/.claude-plugin/marketplace.json`, JSON.stringify({ plugins: [
      { name: 'plain' }, { name: 'listed-off', defaultEnabled: false }, { name: 'listed-on', defaultEnabled: true },
    ] }));
    await write('.claude/settings.json', JSON.stringify({ enabledPlugins: { 'chosen@market': true } }));
    expect((await read()).names).toEqual(['chosen', 'listed-on', 'plain'].map((name) => `claude plugin ${name}:${name}-skill`));
  });

  it('looks where a tool keeps its files when that folder was moved', async () => {
    for (const dir of ['.claude/skills/old', 'c/skills/one', '.codex/skills/old', 'x/skills/two', '.pi/agent/skills/old', 'p/skills/three', '.agents/skills/shared']) await skill(dir);
    const env = { CLAUDE_CONFIG_DIR: path.join(home, 'c'), CODEX_HOME: path.join(home, 'x'), PI_CODING_AGENT_DIR: path.join(home, 'p') };
    const { names } = await read(env);
    expect(names).toEqual(expect.arrayContaining(['claude personal one', 'codex personal two', 'pi personal three', 'pi personal shared']));
    expect(names.filter((name) => name.endsWith('old'))).toEqual([]);
  });

  it('counts the Codex plugins that are on or came with the account, in their newest version', async () => {
    const cache = 'codex-home/plugins/cache/market';
    for (const name of ['on', 'off', 'account', 'left-over']) await skill(`${cache}/${name}/1/skills/${name}-skill`);
    await skill(`${cache}/on/2/skills/newer`);
    await fs.utimes(path.join(home, cache, 'on/1'), 1, 1);
    await write(`${cache}/account/.codex-remote-plugin-install.json`, '{}');
    await write('codex-home/config.toml', '[plugins."on@market"]\nenabled = true\n[plugins."off@market"]\nenabled = false\n');
    expect((await read({ CODEX_HOME: path.join(home, 'codex-home') })).names).toEqual(['codex plugin account:account-skill', 'codex plugin on:newer']);
  });

  it('gives no skills, and no error, when a tool was never used or its files are broken', async () => {
    await write('.claude/plugins/installed_plugins.json', '{broken');
    await write('.codex/config.toml', '= broken');
    expect(await read()).toMatchObject({ skills: [], library: 0 });
  });
});
