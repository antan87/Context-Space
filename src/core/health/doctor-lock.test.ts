import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import fse from 'fs-extra';

// Only the wording of the fresh-lock check is under test: the lock itself is reported fresh.
vi.mock('../workspace/generation-lock.js', () => ({ checkGenerationLock: async () => ({ fresh: true, lock: {}, drift: [] }) }));

import { runDoctor } from './doctor.js';
import { LocalStorageAdapter } from '../adapters/local-storage.js';
import { setActiveStorageProvider } from '../adapters/registry.js';

describe('doctor: generated-context provenance', () => {
  let workspacePath: string;

  beforeEach(async () => {
    setActiveStorageProvider(new LocalStorageAdapter());
    workspacePath = await fs.mkdtemp(path.join(os.tmpdir(), 'contextspace-doctor-lock-'));
    await fs.writeFile(
      path.join(workspacePath, 'contextspace.json'),
      JSON.stringify({ id: 'doctor-lock', branchName: 'doctor-lock', description: 'Doctor', repos: [], assistants: [], mode: 'in-place' }),
    );
  });

  afterEach(async () => { await fse.remove(workspacePath); });

  const provenance = async () =>
    (await runDoctor(workspacePath)).checks.find((check) => check.category === 'Generated Context' && check.name === 'provenance');

  it('names contextspace.lock when that is the lock the workspace has', async () => {
    await fs.writeFile(path.join(workspacePath, 'contextspace.lock'), '{}');
    expect((await provenance())?.message).toBe('repo snapshot and generated-view hashes match contextspace.lock');
  });

  it('names nexusflow.lock only for an older workspace that has just that', async () => {
    await fs.writeFile(path.join(workspacePath, 'nexusflow.lock'), '{}');
    expect((await provenance())?.message).toBe('repo snapshot and generated-view hashes match nexusflow.lock');
  });
});

describe('doctor: which ContextSpace home it uses', () => {
  let workspacePath: string;
  let home: string;
  const saved = { cs: process.env.CONTEXTSPACE_HOME, nf: process.env.NEXUSFLOW_HOME };

  beforeEach(async () => {
    setActiveStorageProvider(new LocalStorageAdapter());
    workspacePath = await fs.mkdtemp(path.join(os.tmpdir(), 'contextspace-doctor-home-'));
    home = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'contextspace-doctor-custom-home-')));
    await fs.writeFile(
      path.join(workspacePath, 'contextspace.json'),
      JSON.stringify({ id: 'doctor-home', branchName: 'doctor-home', description: 'Doctor', repos: [], assistants: [], mode: 'in-place' }),
    );
    delete process.env.CONTEXTSPACE_HOME;
    delete process.env.NEXUSFLOW_HOME;
  });

  afterEach(async () => {
    if (saved.cs === undefined) delete process.env.CONTEXTSPACE_HOME; else process.env.CONTEXTSPACE_HOME = saved.cs;
    if (saved.nf === undefined) delete process.env.NEXUSFLOW_HOME; else process.env.NEXUSFLOW_HOME = saved.nf;
    await fse.remove(workspacePath);
    await fse.remove(home);
  });

  const homeCheck = async () => (await runDoctor(workspacePath)).checks.find((check) => check.category === 'Home');

  it('names the home and that CONTEXTSPACE_HOME chose it', async () => {
    process.env.CONTEXTSPACE_HOME = home;
    expect(await homeCheck()).toMatchObject({ status: 'info', message: `${home} (from CONTEXTSPACE_HOME)` });
  });

  it('names NEXUSFLOW_HOME when that chose it', async () => {
    process.env.NEXUSFLOW_HOME = home;
    expect((await homeCheck())?.message).toBe(`${home} (from NEXUSFLOW_HOME)`);
  });

  it('says when it is the default home', async () => {
    const check = await homeCheck();
    expect(check?.message).toMatch(/ \(the default\)$/);
    expect(check?.message.startsWith(os.homedir())).toBe(true);
  });
});
