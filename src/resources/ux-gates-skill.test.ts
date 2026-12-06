import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import fse from 'fs-extra';

import { getAllSkills, importHarnessSkill, saveSkill, type SkillDiagnostic } from '../utils/skills-catalog.js';
import { resolveWorkspaceSkills, SHIPPED_CATALOG_SKILL_IDS, UX_GATES_SKILL_ID } from './selection.js';
import { previewResourceSelections } from './service.js';
import { findUnexpectedSkillRootEntry } from './skill-package.js';

const skillDir = path.resolve(__dirname, '..', '..', 'resources', 'skills', UX_GATES_SKILL_ID);

describe('the built-in ux-gates skill', () => {
  let tempHome: string;
  const originalCsHome = process.env.CONTEXTSPACE_HOME;
  const originalNfHome = process.env.NEXUSFLOW_HOME;

  beforeEach(async () => {
    tempHome = await fs.mkdtemp(path.join(os.tmpdir(), 'ux-gates-skill-'));
    process.env.CONTEXTSPACE_HOME = tempHome;
    delete process.env.NEXUSFLOW_HOME;
  });

  afterEach(async () => {
    if (originalCsHome === undefined) delete process.env.CONTEXTSPACE_HOME;
    else process.env.CONTEXTSPACE_HOME = originalCsHome;
    if (originalNfHome === undefined) delete process.env.NEXUSFLOW_HOME;
    else process.env.NEXUSFLOW_HOME = originalNfHome;
    await fse.remove(tempHome);
  });

  it('has a valid portable skill package layout with working internal links and Gate 1 / Gate 2 prompt modes', async () => {
    const rootEntries = await fs.readdir(skillDir, { withFileTypes: true });
    expect(findUnexpectedSkillRootEntry(rootEntries)).toBeUndefined();
    expect(rootEntries.some((entry) => entry.isSymbolicLink())).toBe(false);

    const skillMd = (await fs.readFile(path.join(skillDir, 'SKILL.md'), 'utf8')).replace(/\r\n/g, '\n');
    const userCheckMd = (await fs.readFile(path.join(skillDir, 'references', 'user-check.md'), 'utf8')).replace(/\r\n/g, '\n');
    const promptMd = (await fs.readFile(path.join(skillDir, 'references', 'user-check-prompt.md'), 'utf8')).replace(/\r\n/g, '\n');

    for (const [baseFile, content] of [
      [path.join(skillDir, 'SKILL.md'), skillMd],
      [path.join(skillDir, 'references', 'user-check.md'), userCheckMd],
      [path.join(skillDir, 'references', 'user-check-prompt.md'), promptMd],
    ] as const) {
      for (const match of content.matchAll(/\[[^\]]+\]\(([^)]+)\)/g)) {
        const href = match[1]!;
        if (/^(?:https?:|#)/.test(href)) continue;
        const target = path.resolve(path.dirname(baseFile), href.split('#')[0]!);
        const rel = path.relative(skillDir, target);
        expect(rel.startsWith('..') || path.isAbsolute(rel)).toBe(false);
        expect((await fs.lstat(target)).isFile()).toBe(true);
      }
    }

    expect(skillMd).toContain('node <skill-dir>/scripts/capture.mjs');
    expect(skillMd).toContain('`baseline`');
    expect(skillMd).toContain('`before-after`');

    for (const token of ['{{MODE}}', 'baseline', 'before-after', '{{APP_CONTEXT}}', '{{SHOTS}}', '{{TASKS}}', '{{OUT}}', 'BLOCK', 'PASS']) {
      expect(promptMd).toContain(token);
    }
  });

  it('ships a syntax-valid capture.mjs helper with read-only context guards and exclusive non-symlink writes', async () => {
    const captureScript = path.join(skillDir, 'scripts', 'capture.mjs');
    execFileSync(process.execPath, ['--check', captureScript], { encoding: 'utf8' });
    const help = execFileSync(process.execPath, [captureScript, '--help'], { encoding: 'utf8' });
    expect(help).toContain('Usage: node capture.mjs <baseUrl> <outDir> <before|after>');
    expect(help).toContain('--steps');
    expect(help).toContain('--allow-writes');

    const source = await fs.readFile(captureScript, 'utf8');
    expect(source).toContain("serviceWorkers: 'block'");
    expect(source).toContain("await ctx.route('**/*'");

    const captureMod = await import(pathToFileURL(captureScript).href) as {
      sanitizeShotName: (name: string) => string;
      ensureSafeOutputDir: (dirPath: string) => string;
      assertOutputDirUnchanged: (dirPath: string, expected: { dev: bigint; ino: bigint }) => void;
      writeExclusiveFile: (filePath: string, data: Buffer) => void;
      writeExclusivePair: (
        firstPath: string,
        firstData: Buffer,
        secondPath: string,
        secondData: Buffer,
        options?: { fsOps?: { closeSync?: (fd: number) => void }; verifyDir?: () => void },
      ) => void;
    };

    expect(captureMod.sanitizeShotName('01-home / dark')).toBe('01-home-dark');
    expect(() => captureMod.sanitizeShotName('...')).toThrow(/Invalid empty shot name/);

    const realTempHome = await fs.realpath(tempHome);
    const safeDir = captureMod.ensureSafeOutputDir(path.join(realTempHome, 'shots', 'run-1'));
    const outFile = path.join(safeDir, 'before-01-home.txt');
    captureMod.writeExclusiveFile(outFile, Buffer.from('hello', 'utf8'));
    expect(await fs.readFile(outFile, 'utf8')).toBe('hello');
    // Refuses overwriting existing files
    expect(() => captureMod.writeExclusiveFile(outFile, Buffer.from('second', 'utf8'))).toThrow(/already exists/i);

    // Pair write succeeds atomically and rolls back both files on collision or close failure
    const pairPng = path.join(safeDir, 'before-02-pair.png');
    const pairTxt = path.join(safeDir, 'before-02-pair.txt');
    captureMod.writeExclusivePair(pairPng, Buffer.from('png-bytes'), pairTxt, Buffer.from('txt-bytes'));
    expect(await fs.readFile(pairPng, 'utf8')).toBe('png-bytes');
    expect(await fs.readFile(pairTxt, 'utf8')).toBe('txt-bytes');

    const rollbackPng = path.join(safeDir, 'before-03-rollback.png');
    const collidingTxt = path.join(safeDir, 'before-03-rollback.txt');
    await fs.writeFile(collidingTxt, 'preexisting', 'utf8');
    expect(() =>
      captureMod.writeExclusivePair(rollbackPng, Buffer.from('new-png'), collidingTxt, Buffer.from('new-txt')),
    ).toThrow(/already exists/i);
    expect(await fse.pathExists(rollbackPng)).toBe(false);
    expect(await fs.readFile(collidingTxt, 'utf8')).toBe('preexisting');

    // Injected closeSync failure on first fd still closes second fd and rolls back both created files
    const closeErrPng = path.join(safeDir, 'before-03b-closeerr.png');
    const closeErrTxt = path.join(safeDir, 'before-03b-closeerr.txt');
    let closedCount = 0;
    const realFs = await import('node:fs');
    expect(() =>
      captureMod.writeExclusivePair(closeErrPng, Buffer.from('p'), closeErrTxt, Buffer.from('t'), {
        fsOps: {
          closeSync: (fd) => {
            closedCount += 1;
            realFs.closeSync(fd);
            if (closedCount === 1) throw new Error('injected close failure');
          },
        },
      }),
    ).toThrow(/injected close failure/);
    expect(closedCount).toBe(2);
    expect(await fse.pathExists(closeErrPng)).toBe(false);
    expect(await fse.pathExists(closeErrTxt)).toBe(false);

    // Output directory swap detection fails closed if directory is replaced mid-capture
    const swappableDir = captureMod.ensureSafeOutputDir(path.join(realTempHome, 'swappable'));
    const origStat = await fs.lstat(swappableDir, { bigint: true });
    const replacementDir = path.join(realTempHome, 'replacement');
    await fs.mkdir(replacementDir);
    await fs.rmdir(swappableDir);
    await fs.rename(replacementDir, swappableDir);
    expect(() => captureMod.assertOutputDirUnchanged(swappableDir, { dev: origStat.dev, ino: origStat.ino })).toThrow(/changed during capture/i);

    if (process.platform !== 'win32') {
      const outside = path.join(realTempHome, 'outside');
      const existingDescendant = path.join(outside, 'existing-sub');
      await fs.mkdir(existingDescendant, { recursive: true });
      const linkedDir = path.join(realTempHome, 'linked-shots');
      await fs.symlink(outside, linkedDir);

      // Rejects symlink itself, existing descendant under a symlink, and missing dir below an existing descendant of a symlink
      expect(() => captureMod.ensureSafeOutputDir(linkedDir)).toThrow(/non-symlink directory/i);
      expect(() => captureMod.ensureSafeOutputDir(path.join(linkedDir, 'existing-sub'))).toThrow(/non-symlink directory/i);
      expect(() => captureMod.ensureSafeOutputDir(path.join(linkedDir, 'existing-sub', 'new-nested'))).toThrow(/non-symlink directory/i);
      expect(await fse.pathExists(path.join(existingDescendant, 'new-nested'))).toBe(false);

      const outsideFile = path.join(outside, 'target.txt');
      await fs.writeFile(outsideFile, 'keep-me', 'utf8');
      const linkedFile = path.join(safeDir, 'before-04-link.txt');
      await fs.symlink(outsideFile, linkedFile);
      expect(() => captureMod.writeExclusiveFile(linkedFile, Buffer.from('overwrite', 'utf8'))).toThrow();
      expect(await fs.readFile(outsideFile, 'utf8')).toBe('keep-me');

      // Invoking capture.mjs through a symlinked ancestor still triggers the CLI entry point
      const linkedSkillRoot = path.join(realTempHome, 'skill-link');
      await fs.symlink(skillDir, linkedSkillRoot);
      const helpViaSymlink = execFileSync(process.execPath, [path.join(linkedSkillRoot, 'scripts', 'capture.mjs'), '--help'], { encoding: 'utf8' });
      expect(helpViaSymlink).toContain('Usage: node capture.mjs <baseUrl> <outDir> <before|after>');
    }
  });

  it('loads into the catalog as an opt-in shipped skill, respects harness skills, and lets user overrides win', async () => {
    expect(SHIPPED_CATALOG_SKILL_IDS).toContain(UX_GATES_SKILL_ID);

    const diagnostics: SkillDiagnostic[] = [];
    const skills = await getAllSkills(undefined, diagnostics);
    expect(diagnostics).toEqual([]);

    const uxGates = skills.find((skill) => skill.id === UX_GATES_SKILL_ID);
    expect(uxGates).toMatchObject({
      id: 'ux-gates',
      name: 'ux-gates',
      category: 'workflows',
      scope: 'global',
      custom: false,
    });
    expect(uxGates?.alwaysOn).toBeUndefined();
    expect(uxGates?.references?.map((ref) => ref.name).sort()).toEqual(['user-check-prompt.md', 'user-check.md']);
    expect(uxGates?.scripts?.map((script) => script.name)).toEqual(['capture.mjs']);

    // Opt-in: absent from an empty workspace selection, included when picked or when workflows is enabled
    const defaultIds = resolveWorkspaceSkills({ enabledSkills: [], enabledCategories: [], disabledSkills: [] }, skills).skills.map((s) => s.id);
    expect(defaultIds).not.toContain(UX_GATES_SKILL_ID);

    const pickedIds = resolveWorkspaceSkills({ enabledSkills: [UX_GATES_SKILL_ID], enabledCategories: [], disabledSkills: [] }, skills).skills.map((s) => s.id);
    expect(pickedIds).toContain(UX_GATES_SKILL_ID);

    const viaCategory = resolveWorkspaceSkills({ enabledSkills: [], enabledCategories: ['workflows'], disabledSkills: [] }, skills).skills.map((s) => s.id);
    expect(viaCategory).toContain(UX_GATES_SKILL_ID);

    const excepted = resolveWorkspaceSkills({ enabledSkills: [], enabledCategories: ['workflows'], disabledSkills: [UX_GATES_SKILL_ID] }, skills).skills.map((s) => s.id);
    expect(excepted).not.toContain(UX_GATES_SKILL_ID);

    // Materialization preview includes SKILL.md, both references, and capture.mjs
    const preview = await previewResourceSelections([UX_GATES_SKILL_ID], [], ['claude']);
    const uxPreview = preview.find((item) => item.id === UX_GATES_SKILL_ID);
    expect(uxPreview?.skippedMessage).toBeUndefined();
    expect([...(uxPreview?.files ?? [])].sort()).toEqual([
      '.agents/skills/ux-gates/SKILL.md',
      '.agents/skills/ux-gates/references/user-check-prompt.md',
      '.agents/skills/ux-gates/references/user-check.md',
      '.agents/skills/ux-gates/scripts/capture.mjs',
      '.claude/skills/ux-gates/SKILL.md',
      '.claude/skills/ux-gates/references/user-check-prompt.md',
      '.claude/skills/ux-gates/references/user-check.md',
      '.claude/skills/ux-gates/scripts/capture.mjs',
    ]);

    // Existing same-ID harness skill stays visible and importable instead of being shadowed by the shipped fallback
    const harnessHome = await fs.mkdtemp(path.join(os.tmpdir(), 'ux-gates-harness-'));
    try {
      const claudeSkillDir = path.join(harnessHome, '.claude', 'skills', UX_GATES_SKILL_ID);
      await fs.mkdir(claudeSkillDir, { recursive: true });
      await fs.writeFile(
        path.join(claudeSkillDir, 'SKILL.md'),
        '---\nname: ux-gates\ndescription: User Claude UX gates.\ncategory: workflows\n---\n# Harness UX Gates\n',
        'utf8',
      );
      const withHarness = await getAllSkills(undefined, undefined, { harnessHomeDir: harnessHome });
      expect(withHarness.find((skill) => skill.id === UX_GATES_SKILL_ID)).toMatchObject({
        description: 'User Claude UX gates.',
        source: { harness: 'claude' },
      });

      const imported = await importHarnessSkill('claude', UX_GATES_SKILL_ID, { harnessHomeDir: harnessHome });
      expect(imported).toMatchObject({
        id: UX_GATES_SKILL_ID,
        description: 'User Claude UX gates.',
        custom: true,
        scope: 'global',
      });
    } finally {
      await fse.remove(harnessHome);
    }

    // A user-saved skill with the same id cleanly overrides the shipped copy
    await saveSkill({
      name: UX_GATES_SKILL_ID,
      title: 'Custom UX Gates',
      category: 'workflows',
      description: 'Team-customized UX gates.',
      content: '# Custom UX Gates\n',
    });
    const overridden = (await getAllSkills()).find((skill) => skill.id === UX_GATES_SKILL_ID);
    expect(overridden).toMatchObject({ title: 'Custom UX Gates', custom: true, scope: 'global' });
  });
});
