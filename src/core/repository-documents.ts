import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { execa } from 'execa';
import { resolveFeatureRepoPath } from '../utils/feature.js';
import { parsePorcelainZ } from '../utils/multi-git.js';
import { assertNoLinkedPathComponents } from '../resources/fs-safety.js';
import { humanizeDocumentFilename, isEvidencePath, readDocumentHeadMetadata, type DocumentCatalogItem } from './document-catalog.js';
import { listReferenceRepositoryFiles } from './repository-reference-files.js';
import { openableDocumentName, openRootDocumentForStream, repositoryDocumentKind } from './root-documents.js';
import { workspaceFileScope } from './workspace-files.js';
import { resolveWorkspaceReference, type ReferenceRepository } from './workspace-reference-resolve.js';

const SEARCH_LIMIT = 30;
const RECENT_LIMIT = 10;
const METADATA_SCAN_LIMIT = 300;
const CONCURRENCY = 8;
const GIT_TIMEOUT_MS = 10_000;

type Kind = NonNullable<ReturnType<typeof repositoryDocumentKind>>;
interface Candidate {
  repo: ReferenceRepository;
  file: string;
  kind: Kind;
}
interface RepositoryDocument extends DocumentCatalogItem {
  repo: string;
  repoPath: string;
  exact: boolean;
}

async function repositories(root: string) {
  const { feature } = await workspaceFileScope(root);
  return feature.repos.map(stored => ({
    repoName: path.basename(stored),
    repoPath: path.resolve(resolveFeatureRepoPath(feature, root, stored)),
  }));
}

async function listCandidates(
  repos: ReferenceRepository[],
  list: (repo: ReferenceRepository, signal?: AbortSignal) => Promise<readonly string[]>,
  signal?: AbortSignal,
) {
  const candidates: Candidate[] = [];
  let incomplete = false;
  const names = repos.map(repo => repo.repoName.toLowerCase());
  for (const repo of repos) {
    signal?.throwIfAborted();
    if (names.indexOf(repo.repoName.toLowerCase()) !== names.lastIndexOf(repo.repoName.toLowerCase())) {
      incomplete = true;
      continue;
    }
    try {
      for (const file of await list(repo, signal)) {
        const kind = repositoryDocumentKind(file);
        if (!kind || file.includes('\\') || file.startsWith('/')) continue;
        try {
          if (openableDocumentName(file) !== file) continue;
        } catch { continue; }
        const target = path.join(repo.repoPath, file);
        if (repos.some(other => other !== repo && isInside(repo.repoPath, other.repoPath) && isInside(other.repoPath, target))) continue;
        candidates.push({ repo, file, kind });
      }
    } catch {
      signal?.throwIfAborted();
      incomplete = true;
    }
  }
  return { candidates, incomplete };
}

function isInside(root: string, target: string) {
  const relative = path.relative(root, target);
  return relative !== '' && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

async function readCandidate({ repo, file, kind }: Candidate, exact: boolean): Promise<RepositoryDocument | null> {
  try {
    const { handle, size, modifiedAt } = await openRootDocumentForStream(repo.repoPath, file);
    try {
      const metadata = kind === 'markdown' || kind === 'text' || kind === 'html'
        ? await readDocumentHeadMetadata(handle, kind, file)
        : { title: humanizeDocumentFilename(file), excerpt: '' };
      return {
        repo: repo.repoName, repoPath: repo.repoPath, path: file, name: path.posix.basename(file),
        folder: file.includes('/') ? path.posix.dirname(file) : '',
        kind, ...metadata, size, modifiedAt, exact, evidence: false, editable: false,
      };
    } finally {
      await handle.close();
    }
  } catch {
    // Removed or linked files can still appear in Git's listing.
    return null;
  }
}

export async function searchRepositoryDocuments(root: string, rawQuery: string, signal?: AbortSignal) {
  const query = rawQuery.trim();
  const items: RepositoryDocument[] = [];
  if (!query) return { items, truncated: false, incomplete: false };
  const repos = await repositories(root);
  const { candidates, incomplete } = await listCandidates(
    repos,
    (repo, cancelSignal) => listReferenceRepositoryFiles(repo, { timeout: GIT_TIMEOUT_MS, cancelSignal }),
    signal,
  );
  // A resolver hit still has to appear in Git's listing before it can enter the results.
  const reference = incomplete ? null : await resolveWorkspaceReference(root, query);
  const exact = reference?.status === 'found' && reference.target.origin.kind === 'repository'
    ? { repo: reference.target.origin.repoName, file: reference.target.file }
    : null;
  const terms = query.toLowerCase().split(/\s+/);
  const ranked = candidates.map(candidate => {
    const qualifiedPath = `${candidate.repo.repoName}/${candidate.file}`.toLowerCase();
    return {
      candidate,
      qualifiedPath,
      exact: exact?.repo === candidate.repo.repoName && exact.file === candidate.file,
      unmatched: terms.filter(term => !qualifiedPath.includes(term)),
    };
  }).sort((a, b) => Number(b.exact) - Number(a.exact) || a.unmatched.length - b.unmatched.length || a.qualifiedPath.localeCompare(b.qualifiedPath));

  let metadataScans = 0;
  let metadataScanLimited = false;
  const eligible = ranked.filter(entry => {
    if (entry.exact || entry.unmatched.length === 0) return true;
    if (entry.candidate.kind === 'image' || entry.candidate.kind === 'pdf') return false;
    if (metadataScans++ < METADATA_SCAN_LIMIT) return true;
    metadataScanLimited = true;
    return false;
  });
  for (let i = 0; i < eligible.length; i += CONCURRENCY) {
    const batch = await Promise.all(eligible.slice(i, i + CONCURRENCY).map(async entry => {
      const item = await readCandidate(entry.candidate, entry.exact);
      if (!item) return null;
      const text = `${item.title}\n${item.excerpt}`.toLowerCase();
      return entry.exact || entry.unmatched.every(term => text.includes(term)) ? item : null;
    }));
    items.push(...batch.filter(item => item !== null));
    if (items.length > SEARCH_LIMIT) return { items: items.slice(0, SEARCH_LIMIT), truncated: true, incomplete };
  }
  return { items, truncated: false, incomplete: incomplete || metadataScanLimited };
}

async function changedFiles(repo: ReferenceRepository, signal?: AbortSignal) {
  const { stdout } = await execa('git', ['--no-optional-locks', 'status', '--porcelain=v1', '-z', '-uall'], {
    cwd: repo.repoPath, stripFinalNewline: false, maxBuffer: 4 * 1024 * 1024,
    timeout: GIT_TIMEOUT_MS, cancelSignal: signal,
  });
  return parsePorcelainZ(stdout).filter(({ code }) => code === '??' || /[AM]/.test(code)).map(entry => entry.path);
}

export async function recentRepositoryDocuments(root: string, signal?: AbortSignal) {
  const { candidates, incomplete } = await listCandidates(await repositories(root), changedFiles, signal);
  const dated: Array<{ candidate: Candidate; mtime: number }> = [];
  for (let i = 0; i < candidates.length; i += CONCURRENCY) {
    await Promise.all(candidates.slice(i, i + CONCURRENCY).map(async candidate => {
      if (candidate.kind === 'image' || isEvidencePath(candidate.file)) return;
      const target = path.join(candidate.repo.repoPath, candidate.file);
      try {
        await assertNoLinkedPathComponents(candidate.repo.repoPath, target);
        const stat = await fs.lstat(target);
        if (stat.isFile()) dated.push({ candidate, mtime: stat.mtimeMs });
      } catch {
        // A checkout can change while Git status is being read.
      }
    }));
  }
  dated.sort((a, b) => b.mtime - a.mtime || a.candidate.repo.repoName.localeCompare(b.candidate.repo.repoName) || a.candidate.file.localeCompare(b.candidate.file));
  const items = await Promise.all(dated.slice(0, RECENT_LIMIT).map(({ candidate }) => readCandidate(candidate, false)));
  return { items: items.filter(item => item !== null), incomplete };
}
