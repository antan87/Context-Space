import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { findPythonTestMarker } from '../analyzers/python.js';
import { getDomainPack, resolveActiveDomainRules } from '../core/domain-packs.js';
import type { Feature, ProjectAnalysis } from '../types.js';

export interface VerifyCommandSpec {
  command: string;
  args: string[];
  runner: string;
}

interface DetectedTestCommand extends VerifyCommandSpec {
  source: string;
}

export interface ConfiguredTestCommand {
  command: string;
  source: string;
}

interface ResolvedTestCommand extends ConfiguredTestCommand {
  specs: VerifyCommandSpec[];
}

const pythonTestSpec: VerifyCommandSpec = {
  command: process.platform === 'win32' ? 'python' : 'python3',
  args: ['-m', 'pytest', '-p', 'no:cacheprovider'],
  runner: 'pytest',
};

/**
 * Checks whether a file exists at the given path.
 */
async function fileExists(filePath: string): Promise<boolean> {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

/** Parse literal arguments and && chains without invoking a shell. */
export function parseVerificationCommands(input: string): VerifyCommandSpec[] {
  const commands: VerifyCommandSpec[] = [];
  let args: string[] = [];
  let token = '';
  let started = false;
  let quote: string | undefined;
  const finishToken = () => {
    if (started) args.push(token);
    token = '';
    started = false;
  };
  const finishCommand = () => {
    finishToken();
    if (!args.length || !args[0]) throw new Error('Empty verification command.');
    commands.push({ command: args[0], args: args.slice(1), runner: 'custom' });
    args = [];
  };
  for (let i = 0; i < input.length; i++) {
    const char = input[i]!;
    const next = input[i + 1];
    if (char === '\\' && quote !== "'" && next &&
      (next === '"' || next === '\\' || (!quote && /[\s'&]/.test(next)))) {
      token += next;
      started = true;
      i++;
    } else if (quote) {
      if (char === quote) quote = undefined;
      else token += char;
    } else if (char === '"' || char === "'") {
      quote = char;
      started = true;
    } else if (/\s/.test(char)) {
      finishToken();
    } else if (char === '&' && next === '&') {
      finishCommand();
      i++;
    } else if (/[|;&<>]/.test(char)) {
      throw new Error('Verification commands support literal arguments and &&; use a script for other shell operators.');
    } else {
      token += char;
      started = true;
    }
  }
  if (quote) throw new Error('Unterminated quote in verification command.');
  finishCommand();
  return commands;
}

/**
 * Detects the appropriate test command and runner for a repository path.
 */
async function detectTestCommand(repoPath: string): Promise<DetectedTestCommand | null> {
  // 1. Node.js / JavaScript / TypeScript
  const pkgPath = path.join(repoPath, 'package.json');
  if (await fileExists(pkgPath)) {
    try {
      const raw = await fs.readFile(pkgPath, 'utf-8');
      const pkg = JSON.parse(raw);
      if (pkg.scripts && typeof pkg.scripts.test === 'string') {
        if (await fileExists(path.join(repoPath, 'pnpm-lock.yaml'))) {
          return { command: 'pnpm', args: ['test'], runner: 'pnpm', source: 'detected: pnpm-lock.yaml' };
        }
        if (await fileExists(path.join(repoPath, 'yarn.lock'))) {
          return { command: 'yarn', args: ['test'], runner: 'yarn', source: 'detected: yarn.lock' };
        }
        for (const lockfile of ['bun.lockb', 'bun.lock']) {
          if (await fileExists(path.join(repoPath, lockfile))) {
            return { command: 'bun', args: ['test'], runner: 'bun', source: `detected: ${lockfile}` };
          }
        }
        return { command: 'npm', args: ['test'], runner: 'npm', source: 'detected: package.json' };
      }
    } catch {
      // Ignore parse failure; continue detection
    }
  }

  // 2. Rust
  if (await fileExists(path.join(repoPath, 'Cargo.toml'))) {
    return { command: 'cargo', args: ['test'], runner: 'cargo', source: 'detected: Cargo.toml' };
  }

  // 3. Go
  if (await fileExists(path.join(repoPath, 'go.mod'))) {
    return { command: 'go', args: ['test', './...'], runner: 'go', source: 'detected: go.mod' };
  }

  // 4. Python
  const pythonMarker = await findPythonTestMarker(repoPath);
  if (pythonMarker) {
    return { ...pythonTestSpec, source: `detected: ${pythonMarker}` };
  }

  // 5. Makefile
  const makefilePath = path.join(repoPath, 'Makefile');
  if (await fileExists(makefilePath)) {
    try {
      const makeContent = await fs.readFile(makefilePath, 'utf-8');
      if (/^test\s*:/m.test(makeContent)) {
        return { command: 'make', args: ['test'], runner: 'make', source: 'detected: Makefile' };
      }
    } catch {
      // Ignore
    }
  }

  // 6. Java (Maven / Gradle)
  if (await fileExists(path.join(repoPath, 'pom.xml'))) {
    return { command: 'mvn', args: ['test'], runner: 'maven', source: 'detected: pom.xml' };
  }
  for (const buildFile of ['build.gradle', 'build.gradle.kts']) {
    if (await fileExists(path.join(repoPath, buildFile))) {
      const hasWrapper = await fileExists(path.join(repoPath, 'gradlew'));
      return { command: hasWrapper ? './gradlew' : 'gradle', args: ['test'], runner: 'gradle', source: `detected: ${buildFile}` };
    }
  }

  // 7. .NET / C#
  try {
    const entries = await fs.readdir(repoPath);
    const project = entries.find((e) => e.endsWith('.sln') || e.endsWith('.csproj'));
    if (project) {
      return { command: 'dotnet', args: ['test'], runner: 'dotnet', source: `detected: ${project}` };
    }
  } catch {
    // Ignore
  }

  return null;
}

/**
 * Returns the conventional test commands for a repo's detected tech stack,
 * ordered with fast gates (e.g. frontend test suites) first followed by backend gates.
 */
export function getConventionalTestCommands(analysis: ProjectAnalysis): string[] {
  const languages = analysis.techStack?.languages ?? [];
  const commands: string[] = [];

  // Fast gate first: frontend/unit test suites in TypeScript/JavaScript run quickly
  if (languages.includes('typescript') || languages.includes('javascript')) {
    commands.push('npm test');
  }
  if (languages.includes('python')) {
    commands.push('pytest');
  }
  if (languages.includes('go')) {
    commands.push('go test ./...');
  }
  if (languages.includes('rust')) {
    commands.push('cargo test');
  }
  if (languages.includes('csharp')) {
    commands.push('dotnet test');
  }
  if (languages.includes('java')) {
    commands.push(analysis.techStack?.buildTools?.includes('gradle') ? './gradlew test' : 'mvn test');
  }

  if (commands.length === 0) {
    commands.push('npm test');
  }

  return Array.from(new Set(commands));
}

/**
 * Returns the primary conventional test command for a repo's primary language.
 * When multiple test commands exist, returns the first (fastest gate).
 */
export function getConventionalTestCommand(analysis: ProjectAnalysis): string {
  const commands = getConventionalTestCommands(analysis);
  return commands[0] ?? 'npm test';
}

/** Invocation overrides precede the workspace's per-repo defaults. */
export function workspaceTestCommand(
  feature: Feature,
  repoName: string,
  options: { command?: string; tag?: string } = {},
): ConfiguredTestCommand | undefined {
  const pack = options.tag ? getDomainPack(options.tag) : undefined;
  if (options.tag && !pack) throw new Error(`Category / tag pack "${options.tag}" not found.`);
  const domainCommand = pack
    ? pack.verifyCommand
    : resolveActiveDomainRules(feature.organizationId, feature.domainPacks ?? []).compositeVerifyCommand;
  const saved = feature.repoTestCommands;
  const candidates: [string | undefined, string][] = [
    [options.command, 'command-line override'],
    [domainCommand, pack ? `domain pack: ${pack.id}` : 'workspace domain packs'],
    [feature.resumption?.verifyCommand, 'resumption.verifyCommand'],
    [feature.resumption?.testCommand, 'resumption.testCommand'],
    [saved && Object.hasOwn(saved, repoName) ? saved[repoName] : undefined, 'saved for this workspace'],
  ];
  const selected = candidates.find(([command]) => typeof command === 'string' && command.trim());
  return selected ? { command: selected[0]!.trim(), source: selected[1] } : undefined;
}

/** Select the same command for instructions, diagnostics and the gate. */
export async function resolveTestCommand(
  repoPath: string,
  configured?: ConfiguredTestCommand,
): Promise<ResolvedTestCommand | null> {
  if (configured?.command.trim()) {
    return { ...configured, specs: parseVerificationCommands(configured.command) };
  }

  const detected = await detectTestCommand(repoPath);
  if (detected) {
    const { source, ...spec } = detected;
    return { command: [spec.command, ...spec.args].join(' '), source, specs: [spec] };
  }

  return null;
}
