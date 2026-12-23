import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { execa } from 'execa';
import { resolveFeatureRepoPath } from '../../utils/feature.js';
import { parsePorcelainZ } from '../../utils/multi-git.js';
import { assertNoLinkedPathComponents } from '../../utils/fs-safety.js';
import {
  artifactPathKey,
  authorSearchTokens,
  resolveArtifactAuthorship,
  resolveRepoCleanGitAuthors,
  scanSessionArtifactWrites,
  type AggregatedSessionWrite,
} from './artifact-authors.js';
import { humanizeDocumentFilename, isEvidencePath, readDocumentHeadMetadata, type DocumentCatalogItem } from './document-catalog.js';
import { listReferenceRepositoryFiles } from './repository-reference-files.js';
import { openableDocumentName, openRootDocumentForStream, repositoryDocumentKind } from './root-documents.js';
import { workspaceFileScope } from './workspace-files.js';
import { resolveWorkspaceReference, type ReferenceRepository } from './workspace-reference-resolve.js';

const SEARCH_LIMIT = 30;
const RECENT_LIMIT = 10;
const METADATA_SCAN_LIMIT = 300;
const CONCURRENCY = 8;
/** How long one repository's Git may take before the others are shown without it. Tests make it shorter. */
export const gitLimit = { ms: 10_000 };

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

async function readCandidate(
  { repo, file, kind }: Candidate,
  exact: boolean,
  options: {
    sessionWrites?: ReadonlyMap<string, AggregatedSessionWrite>;
    gitAuthorsByRepo?: ReadonlyMap<string, ReadonlyMap<string, string>>;
  } = {},
): Promise<RepositoryDocument | null> {
  try {
    const { handle, size, modifiedAt, fileStats } = await openRootDocumentForStream(repo.repoPath, file);
    try {
      const rawMeta = kind === 'markdown' || kind === 'text' || kind === 'html'
        ? await readDocumentHeadMetadata(handle, kind, file)
        : { title: humanizeDocumentFilename(file), excerpt: '' };
      const { frontmatterAuthor, generated, ...metadata } = rawMeta;
      const key = artifactPathKey(file);
      const sessionWrite = options.sessionWrites?.get(`repo:${repo.repoName}:${key}`);
      const gitAuthor = !frontmatterAuthor && !generated && !sessionWrite
        ? options.gitAuthorsByRepo?.get(repo.repoName)?.get(key)
        : undefined;
      const authorship = resolveArtifactAuthorship({
        frontmatterAuthor,
        generated,
        sessionWrite,
        gitAuthor,
        currentFile: fileStats,
      });
      return {
        repo: repo.repoName, repoPath: repo.repoPath, path: file, name: path.posix.basename(file),
        folder: file.includes('/') ? path.posix.dirname(file) : '',
        kind, ...metadata,
        ...(authorship.author ? { author: authorship.author } : {}),
        ...(authorship.updatedBy ? { updatedBy: authorship.updatedBy } : {}),
        size, modifiedAt, exact, evidence: false, editable: false,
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
    (repo, cancelSignal) => listReferenceRepositoryFiles(repo, { timeout: gitLimit.ms, cancelSignal }),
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

  let textMetadataScans = 0;
  let binaryAuthorScans = 0;
  let metadataScanLimited = false;
  const textEligible: typeof ranked = [];
  const binaryAuthorCandidates: typeof ranked = [];
  for (const entry of ranked) {
    if (entry.exact || entry.unmatched.length === 0) {
      textEligible.push(entry);
      continue;
    }
    if (entry.candidate.kind === 'image' || entry.candidate.kind === 'pdf') {
      if (binaryAuthorScans++ < METADATA_SCAN_LIMIT) {
        binaryAuthorCandidates.push(entry);
      } else {
        metadataScanLimited = true;
      }
      continue;
    }
    if (textMetadataScans++ < METADATA_SCAN_LIMIT) {
      textEligible.push(entry);
    } else {
      metadataScanLimited = true;
    }
  }
  const filesByRepo = new Map<string, string[]>();
  for (const entry of [...textEligible, ...binaryAuthorCandidates]) {
    const list = filesByRepo.get(entry.candidate.repo.repoName);
    if (list) list.push(entry.candidate.file);
    else filesByRepo.set(entry.candidate.repo.repoName, [entry.candidate.file]);
  }
  const [sessionWrites, gitAuthorEntries] = await Promise.all([
    scanSessionArtifactWrites(root, repos, signal),
    Promise.all(repos.map(async (repo): Promise<[string, Map<string, string>]> => [
      repo.repoName,
      await resolveRepoCleanGitAuthors(repo.repoPath, filesByRepo.get(repo.repoName) ?? [], signal),
    ])),
  ]);
  const gitAuthorsByRepo = new Map<string, Map<string, string>>(gitAuthorEntries);

  // Keep text metadata budget independent of binary candidates; only include PDFs/images
  // that match the search terms by resolved session or Git author.
  const matchedBinary = binaryAuthorCandidates.filter(entry => {
    const key = artifactPathKey(entry.candidate.file);
    const sessionWrite = sessionWrites.get(`repo:${entry.candidate.repo.repoName}:${key}`);
    const gitAuthor = !sessionWrite ? gitAuthorsByRepo.get(entry.candidate.repo.repoName)?.get(key) : undefined;
    const authorText = authorSearchTokens(sessionWrite?.author ?? gitAuthor, sessionWrite?.updatedBy).toLowerCase();
    return Boolean(authorText) && entry.unmatched.every(term => authorText.includes(term));
  });
  const eligible = [...textEligible, ...matchedBinary].sort(
    (a, b) => Number(b.exact) - Number(a.exact) || a.unmatched.length - b.unmatched.length || a.qualifiedPath.localeCompare(b.qualifiedPath),
  );

  for (let i = 0; i < eligible.length; i += CONCURRENCY) {
    const batch = await Promise.all(eligible.slice(i, i + CONCURRENCY).map(async entry => {
      const item = await readCandidate(entry.candidate, entry.exact, {
        sessionWrites,
        gitAuthorsByRepo,
      });
      if (!item) return null;
      const authorText = authorSearchTokens(item.author, item.updatedBy);
      const text = `${item.title}\n${item.excerpt}\n${authorText}`.toLowerCase();
      return entry.exact || entry.unmatched.every(term => text.includes(term)) ? item : null;
    }));
    items.push(...batch.filter(item => item !== null));
    if (items.length > SEARCH_LIMIT) break;
  }
  const truncated = items.length > SEARCH_LIMIT;
  const finalItems = truncated ? items.slice(0, SEARCH_LIMIT) : items;
  return { items: finalItems, truncated, incomplete: truncated ? incomplete : (incomplete || metadataScanLimited) };
}

async function changedFiles(repo: ReferenceRepository, signal?: AbortSignal) {
  const { stdout } = await execa('git', ['--no-optional-locks', 'status', '--porcelain=v1', '-z', '-uall'], {
    cwd: repo.repoPath, stripFinalNewline: false, maxBuffer: 4 * 1024 * 1024,
    timeout: gitLimit.ms, cancelSignal: signal,
  });
  return parsePorcelainZ(stdout).filter(({ code }) => code === '??' || /[AM]/.test(code)).map(entry => entry.path);
}

export async function recentRepositoryDocuments(root: string, signal?: AbortSignal) {
  const repos = await repositories(root);
  const [{ candidates, incomplete }, sessionWrites] = await Promise.all([
    listCandidates(repos, changedFiles, signal),
    scanSessionArtifactWrites(root, repos, signal),
  ]);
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
  const items = await Promise.all(dated.slice(0, RECENT_LIMIT).map(({ candidate }) =>
    readCandidate(candidate, false, { sessionWrites })));
  return { items: items.filter(item => item !== null), incomplete };
}
