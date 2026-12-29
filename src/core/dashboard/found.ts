/**
 * @module core/dashboard/found
 * Which vendors the person's projects already use. It looks at the names of files in a project's main folder and at the address of
 * its Git remote, on this computer only. It opens no other file and asks no vendor anything.
 */
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { execa } from 'execa';
import type { FoundSource } from '../../shared/dashboard.js';
import type { VendorDescription } from './vendors.js';

const MAX_PROJECTS = 40;
const PER_VENDOR = 3;

/** The host and the parts of the path of a Git address, written as a web address or as `git@host:path`. */
export function readGitAddress(address: string): { host: string; parts: string[] } | null {
  const match = /^(?:[a-z+]+:\/\/)?(?:[^@/\s]+@)?([A-Za-z0-9.-]+)(?::\d+(?=\/))?[:/](.+?)(?:\.git)?\/?$/.exec(address.trim());
  return match ? { host: match[1]!.toLowerCase(), parts: match[2]!.split('/').filter(Boolean) } : null;
}

export async function findSources(vendors: VendorDescription[], projects: string[], remoteOf = remoteAddress): Promise<FoundSource[]> {
  const looked = await Promise.all([...new Set(projects)].slice(0, MAX_PROJECTS).map(async (project) => {
    const [files, remote] = await Promise.all([fs.readdir(project).catch(() => [] as string[]), remoteOf(project)]);
    return { name: path.basename(project), files: new Set(files), git: remote ? readGitAddress(remote) : null };
  }));
  return vendors.flatMap((vendor) => {
    const { files = [], git } = vendor.foundBy ?? {};
    const found = new Map<string, FoundSource>();
    for (const project of looked) {
      const file = files.find((name) => project.files.has(name));
      if (file) found.set(project.name, { vendor: vendor.id, where: `${file} in ${project.name}`, fields: {} });
      if (git && project.git?.host === git.host && project.git.parts.length === git.path.length) {
        const fields = Object.fromEntries(git.path.map((field, i) => [field, project.git!.parts[i]!]));
        const where = project.git.parts.join('/');
        found.set(where, { vendor: vendor.id, where, fields });
      }
    }
    return [...found.values()].slice(0, PER_VENDOR);
  });
}

async function remoteAddress(project: string): Promise<string | null> {
  try { return (await execa('git', ['config', '--get', 'remote.origin.url'], { cwd: project, timeout: 5000 })).stdout.trim() || null; } catch { return null; }
}
