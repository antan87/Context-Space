/**
 * Honest artifact authorship: records who created or last edited workspace artifacts
 * through ContextSpace, reads explicit YAML frontmatter and auto-generated markers,
 * scans local Claude Code / Codex session tool-use logs (read-only, bounded, cached,
 * verified against affirmative tool results), and checks clean Git history for committed
 * repository docs. Never invents or guesses an author.
 */
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import { constants } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { execa } from 'execa';
import { CORE_SCHEMA, load as yamlLoad } from 'js-yaml';
import { z } from 'zod';
import { assertFileHandleMatchesPath, assertNoLinkedPathComponents, atomicWriteFile, readFileHandleAtMost } from '../../utils/fs-safety.js';
import { getClaudeProjectFolderName } from '../sessions/session-finder.js';
import { parsePorcelainZ } from '../../utils/multi-git.js';
import { assertWorkspaceActive } from '../workspace/archive-guard.js';
import { ensureContextSpaceGitignoreEntries } from '../workspace/contextspace-gitignore.js';
import { acquireLock } from '../../utils/locks.js';
import { loadFeatureConfig } from '../workspace/workspace.js';

export const ARTIFACT_AUTHORS_CAP = 2000;
export const ARTIFACT_AUTHORS_MAX_BYTES = 1024 * 1024;
export const MARKDOWN_HEAD_MAX_BYTES = 8192;
const SESSION_MAX_BYTES = 4 * 1024 * 1024;
const SESSION_HEADER_BYTES = 16 * 1024;
const MAX_CLAUDE_DIR_ENTRIES = 100;
const MAX_CLAUDE_SESSIONS = 30;
const MAX_CODEX_FILES_CHECKED = 120;
const MAX_CODEX_ENTRIES_VISITED = 1500;
const MAX_CODEX_SESSIONS = 30;
const SESSION_CACHE_MAX = 200;
const WORKSPACE_SCAN_TTL_MS = 3_000;
const GIT_COMMIT_CACHE_MAX = 1000;
const GIT_TIMEOUT_MS = 3_000;
const BIRTHTIME_CREATION_TOLERANCE_MS = 10_000;

/** Includes ASCII control chars, DEL, Arabic Letter Mark (U+061C), zero-width & bidi controls, BOM. */
const CONTROL_AND_BIDI_RE = /[\x00-\x1f\x7f\u061c\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g;

/** Generated stamp only outside CommonMark 4-space/tab code indentation at the top of the document. */
const AUTO_GENERATED_HEAD_RE = /^\uFEFF?(?: {0,3}\r?\n)* {0,3}<!--\s*(?:AUTO-GENERATED|Generated)\s+(?:by\s+ContextSpace|from\s+AGENTS\.md)\b[^>\r\n]*-->/i;

const CANONICAL_ACTORS = new Map<string, string>([
  ['user', 'user'],
  ['you', 'user'],
  ['me', 'user'],
  ['human', 'user'],
  ['owner', 'user'],
  ['claude', 'claude'],
  ['claude code', 'claude'],
  ['claude-code', 'claude'],
  ['anthropic claude', 'claude'],
  ['codex', 'codex'],
  ['openai codex', 'codex'],
  ['codex cli', 'codex'],
  ['codex-cli', 'codex'],
  ['contextspace', 'contextspace'],
  ['context space', 'contextspace'],
  ['nexusflow', 'contextspace'],
  ['antigravity', 'antigravity'],
  ['agy', 'antigravity'],
  ['copilot', 'copilot'],
  ['github copilot', 'copilot'],
  ['copilot cli', 'copilot'],
  ['cursor', 'cursor'],
  ['gemini', 'gemini'],
  ['gemini cli', 'gemini'],
  ['gemini-cli', 'gemini'],
  ['opencode', 'opencode'],
  ['pi', 'pi'],
  ['aider', 'aider'],
  ['cline', 'cline'],
  ['windsurf', 'windsurf'],
  ['agent', 'agent'],
  ['ai', 'agent'],
  ['the ai', 'agent'],
  ['assistant', 'agent'],
]);

/** Explicit allowlist of assistant harness ids MCP callers may claim (never `'user'` or arbitrary human names). */
const MCP_ALLOWED_ACTORS = new Set([
  'claude',
  'codex',
  'antigravity',
  'copilot',
  'cursor',
  'gemini',
  'opencode',
  'pi',
  'aider',
  'cline',
  'windsurf',
  'agent',
]);

/**
 * Normalizes an author value into a safe, bounded string (<= 40 chars).
 * Maps known tool names (`claude`, `codex`, `user`, `contextspace`, …) to canonical ids
 * while preserving readable human names (e.g. `Jonas Lind`). Prototype-safe via `Map`.
 */
export function normalizeArtifactAuthor(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  let clean = value.replace(CONTROL_AND_BIDI_RE, '').replace(/\s+/g, ' ').trim();
  if ((clean.startsWith('"') && clean.endsWith('"')) || (clean.startsWith("'") && clean.endsWith("'"))) {
    clean = clean.slice(1, -1).trim();
  }
  if (!clean) return undefined;
  const canonical = CANONICAL_ACTORS.get(clean.toLowerCase());
  if (canonical) return canonical;
  return clean.slice(0, 40).trim() || undefined;
}

/**
 * Normalizes an MCP-provided harness string. Reserves `'user'` for UI writes and
 * restricts MCP attribution to known assistant identities or generic `'agent'`.
 */
export function normalizeMcpArtifactActor(harness: unknown): string {
  const normalized = normalizeArtifactAuthor(harness);
  if (normalized && MCP_ALLOWED_ACTORS.has(normalized)) return normalized;
  return 'agent';
}

export interface ParsedMarkdownHeader {
  body: string;
  frontmatterAuthor?: string;
  generated?: boolean;
}

/**
 * Shared bounded Markdown header parser used across catalog, preview, and mutations.
 * Accepts valid YAML frontmatter mappings (including leading comments and quoted keys)
 * and extracts string-scalar `author` / `written_by` / `by` values without misreading
 * horizontal rules or indented code examples.
 */
export function parseMarkdownHeader(content: string): ParsedMarkdownHeader {
  const generated = AUTO_GENERATED_HEAD_RE.test(content.slice(0, 512));
  const clean = content.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  // Match opening/closing frontmatter delimiters on the raw text so the 8 KiB raw-byte limit
  // through the closing delimiter matches the bounded prefix read by catalog and Move identically.
  const openRaw = /^\uFEFF?---[ \t]*\r?\n/.exec(content);
  if (!openRaw) {
    return { body: clean, ...(generated ? { generated: true } : {}) };
  }
  const restRaw = content.slice(openRaw[0].length);
  const closeRaw = /^---[ \t]*(?:\r?\n|$)/m.exec(restRaw);
  if (!closeRaw || closeRaw.index === undefined) {
    return { body: clean, ...(generated ? { generated: true } : {}) };
  }
  const closeEndInRaw = openRaw[0].length + closeRaw.index + closeRaw[0].replace(/\r?\n$/, '').length;
  if (Buffer.byteLength(content.slice(0, closeEndInRaw), 'utf8') > MARKDOWN_HEAD_MAX_BYTES) {
    return { body: clean, ...(generated ? { generated: true } : {}) };
  }
  const frontmatterBody = restRaw.slice(0, closeRaw.index).replace(/\r\n?/g, '\n');

  let parsed: unknown;
  try {
    parsed = yamlLoad(frontmatterBody, { schema: CORE_SCHEMA });
  } catch {
    return { body: clean, ...(generated ? { generated: true } : {}) };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { body: clean, ...(generated ? { generated: true } : {}) };
  }
  const entries = Object.entries(parsed as Record<string, unknown>);
  if (entries.length === 0) {
    return { body: clean, ...(generated ? { generated: true } : {}) };
  }
  let frontmatterAuthor: string | undefined;
  for (const candidateKey of ['author', 'written_by', 'by']) {
    const hit = entries.find(([key]) => key.toLowerCase() === candidateKey);
    if (!hit) continue;
    if (typeof hit[1] !== 'string') break;
    const normalized = normalizeArtifactAuthor(hit[1]);
    if (normalized) {
      frontmatterAuthor = normalized;
      break;
    }
  }
  const afterClose = restRaw.slice(closeRaw.index + closeRaw[0].length).replace(/\r\n?/g, '\n');
  return {
    body: afterClose,
    ...(frontmatterAuthor ? { frontmatterAuthor } : {}),
    ...(generated ? { generated: true } : {}),
  };
}

/** Extracts explicit frontmatter author and leading generated marker using the shared parser. */
export function extractMarkdownAuthorSignals(content: string): { frontmatterAuthor?: string; generated?: boolean } {
  const { frontmatterAuthor, generated } = parseMarkdownHeader(content);
  return {
    ...(frontmatterAuthor ? { frontmatterAuthor } : {}),
    ...(generated ? { generated: true } : {}),
  };
}

/** Filesystem-aware lookup key shared between session scanner and consumers. */
export function artifactPathKey(relPath: string): string {
  const normalized = relPath.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

/** Display tokens used for searching artifacts by author on backend search routes. */
export function authorSearchTokens(author?: string, updatedBy?: string): string {
  const tokens: string[] = [];
  for (const raw of [author, updatedBy]) {
    if (!raw) continue;
    const lower = raw.toLowerCase();
    tokens.push(lower);
    if (lower === 'user') tokens.push('you', 'by you');
    else if (lower === 'agent') tokens.push('ai', 'the ai', 'by the ai');
    else tokens.push(`by ${lower}`);
  }
  return tokens.join(' ');
}

const relativePathSchema = z
  .string()
  .min(1)
  .max(4096)
  .refine(
    (p) => !p.startsWith('/') && !p.includes('\\') && !p.split('/').some((seg) => seg === '' || seg === '.' || seg === '..') && !/[\x00-\x1f\x7f]/.test(p),
  );

const entrySchema = z.object({
  author: z.string().min(1).max(40).optional(),
  createdAt: z.string().max(40).optional(),
  createdConfirmed: z.boolean().optional(),
  generationCutoffAt: z.string().max(40).optional(),
  fileDev: z.string().max(40).optional(),
  fileIno: z.string().max(40).optional(),
  updatedBy: z.string().min(1).max(40).optional(),
  updatedAt: z.string().max(40).optional(),
});

const storeSchema = z.object({
  version: z.literal(1),
  entries: z.record(z.string(), entrySchema),
});

export type ArtifactAuthorEntry = z.infer<typeof entrySchema>;
export interface ResolvedArtifactAuthorship {
  author?: string;
  updatedBy?: string;
}
export interface CurrentFileStats {
  dev?: bigint;
  ino?: bigint;
  birthtimeMs?: number;
}

class DamagedArtifactAuthorsError extends Error {
  constructor(message = 'The artifact authors file is damaged.') {
    super(message);
    this.name = 'DamagedArtifactAuthorsError';
  }
}

const storePathOf = (root: string) => path.join(root, '.contextspace/artifact-authors.json');

function normalizeRelKey(relPath: string): string | null {
  const normalized = relPath.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  const parsed = relativePathSchema.safeParse(normalized);
  return parsed.success ? parsed.data : null;
}

function parseIsoMs(iso: string | undefined): number {
  if (!iso) return 0;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
}

async function readStoreStrict(root: string): Promise<Record<string, ArtifactAuthorEntry>> {
  const file = storePathOf(root);
  await assertNoLinkedPathComponents(root, file);
  let handle: fs.FileHandle | undefined;
  try {
    handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    await assertFileHandleMatchesPath(handle, file);
    await assertNoLinkedPathComponents(root, file);
    const bytes = await readFileHandleAtMost(handle, ARTIFACT_AUTHORS_MAX_BYTES + 1);
    if (bytes.length > ARTIFACT_AUTHORS_MAX_BYTES) {
      throw new DamagedArtifactAuthorsError();
    }
    let parsed: z.infer<typeof storeSchema>;
    try {
      const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      parsed = storeSchema.parse(JSON.parse(text));
    } catch {
      throw new DamagedArtifactAuthorsError();
    }
    const cleaned: Record<string, ArtifactAuthorEntry> = Object.create(null);
    for (const [rawKey, rawEntry] of Object.entries(parsed.entries)) {
      const key = normalizeRelKey(rawKey);
      if (!key) continue;
      const author = normalizeArtifactAuthor(rawEntry.author);
      const updatedBy = normalizeArtifactAuthor(rawEntry.updatedBy);
      const cutoff = rawEntry.generationCutoffAt && parseIsoMs(rawEntry.generationCutoffAt) > 0
        ? rawEntry.generationCutoffAt
        : undefined;
      if (!author && !updatedBy && !cutoff) continue;
      cleaned[artifactPathKey(key)] = {
        ...(author ? { author } : {}),
        ...(rawEntry.createdAt && parseIsoMs(rawEntry.createdAt) > 0 ? { createdAt: rawEntry.createdAt } : {}),
        ...(rawEntry.createdConfirmed ? { createdConfirmed: true } : {}),
        ...(cutoff ? { generationCutoffAt: cutoff } : {}),
        ...(rawEntry.fileDev ? { fileDev: rawEntry.fileDev } : {}),
        ...(rawEntry.fileIno ? { fileIno: rawEntry.fileIno } : {}),
        ...(updatedBy ? { updatedBy } : {}),
        ...(rawEntry.updatedAt && parseIsoMs(rawEntry.updatedAt) > 0 ? { updatedAt: rawEntry.updatedAt } : {}),
      };
    }
    return cleaned;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return Object.create(null);
    throw error;
  } finally {
    if (handle) await handle.close().catch(() => {});
  }
}

/** Reads local `.contextspace/artifact-authors.json`. Never throws on missing or damaged files during listing. */
export async function readArtifactAuthors(root: string): Promise<Record<string, ArtifactAuthorEntry>> {
  try {
    return await readStoreStrict(root);
  } catch {
    return Object.create(null);
  }
}

function serializeBoundedStore(entries: Record<string, ArtifactAuthorEntry>): string {
  const keys = Object.keys(entries);
  const sortOldestFirst = () => keys.sort((a, b) => {
    const aMs = Math.max(
      parseIsoMs(entries[a]?.updatedAt),
      parseIsoMs(entries[a]?.createdAt),
      parseIsoMs(entries[a]?.generationCutoffAt),
    );
    const bMs = Math.max(
      parseIsoMs(entries[b]?.updatedAt),
      parseIsoMs(entries[b]?.createdAt),
      parseIsoMs(entries[b]?.generationCutoffAt),
    );
    return aMs - bMs || a.localeCompare(b);
  });

  if (keys.length > ARTIFACT_AUTHORS_CAP) {
    sortOldestFirst();
    const drop = keys.length - ARTIFACT_AUTHORS_CAP;
    for (let i = 0; i < drop; i++) {
      delete entries[keys[i]!];
    }
    keys.splice(0, drop);
  }

  let serialized = `${JSON.stringify({ version: 1, entries })}\n`;
  if (Buffer.byteLength(serialized, 'utf8') <= ARTIFACT_AUTHORS_MAX_BYTES) {
    return serialized;
  }

  sortOldestFirst();
  while (keys.length > 0 && Buffer.byteLength(serialized, 'utf8') > ARTIFACT_AUTHORS_MAX_BYTES) {
    const batch = Math.max(1, Math.ceil(keys.length * 0.1));
    for (let i = 0; i < batch && keys.length > 0; i++) {
      const oldest = keys.shift()!;
      delete entries[oldest];
    }
    serialized = `${JSON.stringify({ version: 1, entries })}\n`;
  }
  return serialized;
}

async function mutateStore<T>(root: string, apply: (entries: Record<string, ArtifactAuthorEntry>) => T): Promise<T> {
  const feature = await loadFeatureConfig(root).catch(() => null);
  if (feature) assertWorkspaceActive(feature, 'record artifact author');

  const dir = path.join(root, '.contextspace');
  const file = storePathOf(root);
  const lock = `${file}.lock`;
  await assertNoLinkedPathComponents(root, dir);
  await fs.mkdir(dir, { recursive: true });
  await assertNoLinkedPathComponents(root, file);
  await assertNoLinkedPathComponents(root, lock);

  const release = await acquireLock(lock, {
    staleMs: 30_000,
    timeoutMs: 10_000,
    timeoutMessage: 'Another writer is saving artifact authors. Retry.',
  });
  try {
    let entries: Record<string, ArtifactAuthorEntry>;
    try {
      entries = await readStoreStrict(root);
    } catch (error) {
      if (!(error instanceof DamagedArtifactAuthorsError)) throw error;
      await fs.rename(file, `${file}.damaged-${Date.now()}-${randomUUID()}`).catch(() => {});
      entries = Object.create(null);
    }

    const result = apply(entries);
    const payload = serializeBoundedStore(entries);

    await ensureContextSpaceGitignoreEntries(root, ['artifact-authors.json*']);
    await atomicWriteFile(file, payload, () => assertNoLinkedPathComponents(root, file), { renameOnly: true });
    return result;
  } finally {
    await release();
  }
}

function matchesStoredFileIdentity(
  entry: ArtifactAuthorEntry | undefined,
  identity: { dev?: bigint; ino?: bigint } | undefined,
): boolean {
  if (!entry?.fileDev || !entry?.fileIno) return true;
  if (identity?.dev === undefined || identity?.ino === undefined) return true;
  return entry.fileDev === String(identity.dev) && entry.fileIno === String(identity.ino);
}

/**
 * Records a create or edit event performed through ContextSpace (UI save/upload or MCP).
 * On edit, preserves the resolved author of the verified pre-write revision (`existingAuthor` wins over stale ledger author),
 * and drops any stale ledger entry whose bound `(fileDev, fileIno)` does not match the pre-mutation file identity.
 */
export async function recordArtifactWrite(
  root: string,
  relPath: string,
  actor: string,
  options: {
    created: boolean;
    existingAuthor?: string;
    at?: string;
    fileIdentity?: { dev: bigint; ino: bigint };
    previousFileIdentity?: { dev?: bigint; ino?: bigint };
  },
): Promise<ArtifactAuthorEntry | undefined> {
  const key = normalizeRelKey(relPath);
  const normalizedActor = normalizeArtifactAuthor(actor);
  if (!key || !normalizedActor) return undefined;
  const storeKey = artifactPathKey(key);
  const now = options.at && parseIsoMs(options.at) > 0 ? options.at : new Date().toISOString();
  const existingAuthor = normalizeArtifactAuthor(options.existingAuthor);
  const fileDev = options.fileIdentity ? String(options.fileIdentity.dev) : undefined;
  const fileIno = options.fileIdentity ? String(options.fileIdentity.ino) : undefined;

  return mutateStore(root, (entries) => {
    const current = entries[storeKey];
    if (options.created) {
      const next: ArtifactAuthorEntry = {
        author: existingAuthor ?? normalizedActor,
        createdAt: now,
        createdConfirmed: true,
        generationCutoffAt: now,
        ...(fileDev ? { fileDev } : {}),
        ...(fileIno ? { fileIno } : {}),
        updatedBy: normalizedActor,
        updatedAt: now,
      };
      entries[storeKey] = next;
      return next;
    }
    // Never carry forward authorship from a deleted file's ledger entry when the pre-mutation inode differs.
    const sameFile = matchesStoredFileIdentity(current, options.previousFileIdentity);
    const usableCurrent = sameFile ? current : undefined;
    const preservedAuthor = existingAuthor ?? usableCurrent?.author;
    const cutoff = current?.generationCutoffAt ?? (!sameFile ? now : undefined);
    const next: ArtifactAuthorEntry = {
      ...(preservedAuthor ? { author: preservedAuthor } : {}),
      ...(usableCurrent?.createdAt ? { createdAt: usableCurrent.createdAt } : {}),
      ...(usableCurrent?.createdConfirmed ? { createdConfirmed: true } : {}),
      ...(cutoff ? { generationCutoffAt: cutoff } : {}),
      ...(fileDev ? { fileDev } : {}),
      ...(fileIno ? { fileIno } : {}),
      updatedBy: normalizedActor,
      updatedAt: now,
    };
    entries[storeKey] = next;
    return next;
  });
}

/**
 * Migrates stored authorship when a workspace document is renamed or moved.
 * Always writes a destination-generation cutoff so older session events on a previously vacant
 * destination path can never resurrect, and ignores stale source ledger entries whose inode mismatches.
 */
export async function moveArtifactAuthor(
  root: string,
  fromPath: string,
  toPath: string,
  fallback?: ResolvedArtifactAuthorship,
  options?: { at?: string; fileIdentity?: { dev: bigint; ino: bigint }; previousFileIdentity?: { dev?: bigint; ino?: bigint } },
): Promise<ArtifactAuthorEntry | undefined> {
  const fromNorm = normalizeRelKey(fromPath);
  const toNorm = normalizeRelKey(toPath);
  if (!fromNorm || !toNorm) return undefined;
  const fromKey = artifactPathKey(fromNorm);
  const toKey = artifactPathKey(toNorm);
  if (fromKey === toKey) return undefined;
  const now = options?.at && parseIsoMs(options.at) > 0 ? options.at : new Date().toISOString();
  const fileDev = options?.fileIdentity ? String(options.fileIdentity.dev) : undefined;
  const fileIno = options?.fileIdentity ? String(options.fileIdentity.ino) : undefined;

  return mutateStore(root, (entries) => {
    const existing = entries[fromKey];
    delete entries[fromKey];
    const usableExisting = matchesStoredFileIdentity(existing, options?.previousFileIdentity) ? existing : undefined;
    const fallbackAuthor = normalizeArtifactAuthor(fallback?.author);
    const fallbackUpdatedBy = normalizeArtifactAuthor(fallback?.updatedBy);
    const author = fallbackAuthor ?? usableExisting?.author;
    const updatedBy = fallbackUpdatedBy ?? usableExisting?.updatedBy;
    const next: ArtifactAuthorEntry = {
      ...(author ? { author } : {}),
      ...(usableExisting?.createdAt ? { createdAt: usableExisting.createdAt } : {}),
      ...(usableExisting?.createdConfirmed ? { createdConfirmed: true } : {}),
      generationCutoffAt: now,
      ...(fileDev ? { fileDev } : {}),
      ...(fileIno ? { fileIno } : {}),
      ...(updatedBy ? { updatedBy } : {}),
      ...(usableExisting?.updatedAt ? { updatedAt: usableExisting.updatedAt } : {}),
    };
    entries[toKey] = next;
    return author || updatedBy ? next : undefined;
  });
}

// ─── Read-only AI session tool-use attribution ──────────────────────────────

type SessionMutationEvent =
  | { kind: 'create' | 'edit' | 'delete'; filePath: string; actor: string; atMs: number; callAtMs?: number; needsAbsenceCheck?: boolean; sessionKey?: string }
  | { kind: 'move'; fromPath: string; toPath: string; actor: string; atMs: number; sessionKey?: string };

interface FileIdentity {
  dev: bigint;
  ino: bigint;
  mtimeMs: number;
  size: number;
}

interface SessionEventsCacheEntry extends FileIdentity {
  events: SessionMutationEvent[];
}

export interface AggregatedSessionWrite {
  author?: string;
  authorNeedsAbsenceCheck?: boolean;
  firstCallAtMs?: number;
  firstAtMs: number;
  updatedBy?: string;
  lastAtMs: number;
}

interface InFlightScan {
  controller: AbortController;
  subscribers: number;
  promise: Promise<Map<string, AggregatedSessionWrite>>;
}

const sessionEventCache = new Map<string, SessionEventsCacheEntry>();
const recentWorkspaceScans = new Map<string, { at: number; map: Map<string, AggregatedSessionWrite> }>();
const inFlightScans = new Map<string, InFlightScan>();
const gitCommitRawCache = new Map<string, { rawName: string; rawEmail: string }>();

export function clearArtifactAuthorCaches(): void {
  sessionEventCache.clear();
  recentWorkspaceScans.clear();
  inFlightScans.clear();
  gitCommitRawCache.clear();
}

function lruSet<K, V>(map: Map<K, V>, key: K, value: V, max: number): void {
  if (map.has(key)) map.delete(key);
  else if (map.size >= max) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
  map.set(key, value);
}

function sameFileIdentity(a: FileIdentity, b: FileIdentity): boolean {
  return a.dev === b.dev && a.ino === b.ino && a.mtimeMs === b.mtimeMs && a.size === b.size;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

type PatchOp =
  | { kind: 'create' | 'edit' | 'delete'; filePath: string }
  | { kind: 'move'; fromPath: string; toPath: string };

function parseApplyPatchOps(patchText: string): PatchOp[] {
  const ops: PatchOp[] = [];
  const lines = patchText.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i]!;
    const addMatch = /^\*\*\* Add File:\s*(.+?)\s*$/.exec(rawLine);
    if (addMatch?.[1]) {
      ops.push({ kind: 'create', filePath: addMatch[1] });
      continue;
    }
    const delMatch = /^\*\*\* Delete File:\s*(.+?)\s*$/.exec(rawLine);
    if (delMatch?.[1]) {
      ops.push({ kind: 'delete', filePath: delMatch[1] });
      continue;
    }
    const updateMatch = /^\*\*\* Update File:\s*(.+?)\s*$/.exec(rawLine);
    if (updateMatch?.[1]) {
      const nextLine = lines[i + 1] ?? '';
      const moveMatch = /^\*\*\* Move to:\s*(.+?)\s*$/.exec(nextLine);
      if (moveMatch?.[1]) {
        ops.push({ kind: 'move', fromPath: updateMatch[1], toPath: moveMatch[1] });
        i += 1;
      } else {
        ops.push({ kind: 'edit', filePath: updateMatch[1] });
      }
    }
  }
  return ops;
}

function extractPatchString(raw: unknown): string | undefined {
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (
      trimmed.startsWith('*** Begin Patch')
      || trimmed.includes('*** Add File:')
      || trimmed.includes('*** Update File:')
      || trimmed.includes('*** Delete File:')
    ) {
      return raw;
    }
    if (trimmed.startsWith('{')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (isRecord(parsed)) {
          if (typeof parsed.input === 'string') return parsed.input;
          if (typeof parsed.patch === 'string') return parsed.patch;
        }
      } catch {
        return undefined;
      }
    }
  } else if (isRecord(raw)) {
    if (typeof raw.input === 'string') return raw.input;
    if (typeof raw.patch === 'string') return raw.patch;
  }
  return undefined;
}

function extractFilePathArg(raw: unknown): string | undefined {
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed.startsWith('{')) return undefined;
    try {
      const parsed = JSON.parse(trimmed);
      if (isRecord(parsed)) {
        if (typeof parsed.file_path === 'string') return parsed.file_path;
        if (typeof parsed.path === 'string') return parsed.path;
      }
    } catch {
      return undefined;
    }
  } else if (isRecord(raw)) {
    if (typeof raw.file_path === 'string') return raw.file_path;
    if (typeof raw.path === 'string') return raw.path;
  }
  return undefined;
}

function extractTextFromContent(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => (isRecord(part) && typeof part.text === 'string' ? part.text : ''))
      .filter(Boolean)
      .join('\n');
  }
  return '';
}

const CODEX_ERROR_TEXT_RE = /\bprocess exited with code [1-9]\d*\b|\bexit[_ ]code[:=]\s*[1-9]\d*\b|apply_patch verification failed|^\s*(?:error\b|failed\b|rejected\b|permission denied)/im;
const CODEX_AFFIRMATIVE_TEXT_RE = /(?:^|\n)Success\.\s+Updated the following files:|(?:^|\n)Success\.(?:\s|$)|(?:^|\n)Updated the following files:|(?:^|\n)File created successfully\b|(?:^|\n)Exit code:\s*0\b/i;
const CODEX_FAIL_STATUS_RE = /^(?:failed|error|rejected|cancelled|aborted)$/i;

function envelopeFailureAndExit(obj: Record<string, unknown>): { failed: boolean; exitZero: boolean } {
  if (obj.is_error === true || Boolean(obj.error)) return { failed: true, exitZero: false };
  if (typeof obj.status === 'string' && CODEX_FAIL_STATUS_RE.test(obj.status.trim())) {
    return { failed: true, exitZero: false };
  }
  const meta = isRecord(obj.metadata) ? obj.metadata : undefined;
  if (typeof obj.exit_code === 'number' && obj.exit_code !== 0) return { failed: true, exitZero: false };
  if (typeof meta?.exit_code === 'number' && meta.exit_code !== 0) return { failed: true, exitZero: false };
  const exitZero = obj.exit_code === 0 || meta?.exit_code === 0;
  return { failed: false, exitZero };
}

/**
 * Normalizes supported Codex tool output envelopes and rejects any explicit failure flag,
 * error status, or non-zero exit code BEFORE evaluating affirmative success text.
 */
function isCodexOutputSuccessful(payload: Record<string, unknown>): { ok: boolean; text: string } {
  const outer = envelopeFailureAndExit(payload);
  if (outer.failed) return { ok: false, text: '' };
  const rawText = extractTextFromContent(payload.output).trim();
  if (!rawText) return { ok: false, text: '' };

  let innerText = rawText;
  let innerExitZero = false;
  if (rawText.startsWith('{')) {
    try {
      const parsed = JSON.parse(rawText);
      if (isRecord(parsed)) {
        const inner = envelopeFailureAndExit(parsed);
        if (inner.failed) return { ok: false, text: rawText };
        innerExitZero = inner.exitZero;
        if (typeof parsed.output === 'string') innerText = parsed.output;
      }
    } catch {}
  }

  if (CODEX_ERROR_TEXT_RE.test(innerText)) return { ok: false, text: innerText };
  const ok = outer.exitZero || innerExitZero || CODEX_AFFIRMATIVE_TEXT_RE.test(innerText);
  return { ok, text: innerText };
}

function resolveEventPath(rawPath: string, baseCwd: string | undefined): string | null {
  const cleaned = rawPath.trim();
  if (!cleaned || /[\x00-\x1f\x7f]/.test(cleaned)) return null;
  if (path.isAbsolute(cleaned)) return path.resolve(cleaned);
  if (!baseCwd) return null;
  return path.resolve(baseCwd, cleaned);
}

interface SessionWindowResult {
  headLines: string[];
  tailLines: string[];
  hadGap: boolean;
}

/**
 * Reads a bounded window of a session file without losing a complete record that begins
 * right at the tail offset (peeks 1 byte before `tailOffset` to check for `\n`), and reports
 * whether an omitted middle gap occurred so relative tail paths do not assume a stale header cwd.
 */
async function readSessionWindow(handle: fs.FileHandle, size: number): Promise<SessionWindowResult> {
  if (size <= SESSION_MAX_BYTES) {
    const bytes = await readFileHandleAtMost(handle, SESSION_MAX_BYTES);
    const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
    return { headLines: text.split(/\r?\n/), tailLines: [], hadGap: false };
  }
  const headBuf = Buffer.alloc(SESSION_HEADER_BYTES);
  const headRead = await handle.read(headBuf, 0, headBuf.length, 0);
  const tailOffset = Math.max(SESSION_HEADER_BYTES, size - SESSION_MAX_BYTES);
  const peekOffset = tailOffset - 1;
  const tailLen = size - peekOffset;
  const tailBuf = Buffer.alloc(tailLen);
  let readTotal = 0;
  while (readTotal < tailLen) {
    const chunk = await handle.read(tailBuf, readTotal, tailLen - readTotal, peekOffset + readTotal);
    if (chunk.bytesRead <= 0) break;
    readTotal += chunk.bytesRead;
  }
  const headText = new TextDecoder('utf-8', { fatal: false }).decode(headBuf.subarray(0, headRead.bytesRead));
  const startsAtBoundary = readTotal > 0 && tailBuf[0] === 0x0a;
  const rawTail = new TextDecoder('utf-8', { fatal: false }).decode(tailBuf.subarray(1, readTotal));
  let tailText = rawTail;
  if (!startsAtBoundary) {
    const firstNl = rawTail.indexOf('\n');
    tailText = firstNl >= 0 ? rawTail.slice(firstNl + 1) : '';
  }
  return {
    headLines: headText.split(/\r?\n/),
    tailLines: tailText ? tailText.split(/\r?\n/) : [],
    hadGap: true,
  };
}

async function scanClaudeSessionFile(
  trustedBase: string,
  filePath: string,
  fallbackCwd: string,
  signal?: AbortSignal,
): Promise<SessionMutationEvent[]> {
  signal?.throwIfAborted();
  let handle: fs.FileHandle | undefined;
  try {
    await assertNoLinkedPathComponents(trustedBase, filePath);
    handle = await fs.open(filePath, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    const stat = await assertFileHandleMatchesPath(handle, filePath);
    await assertNoLinkedPathComponents(trustedBase, filePath);
    const identity: FileIdentity = {
      dev: stat.dev,
      ino: stat.ino,
      mtimeMs: Number(stat.mtimeMs),
      size: Number(stat.size),
    };
    const cached = sessionEventCache.get(filePath);
    if (cached && sameFileIdentity(cached, identity)) {
      return cached.events;
    }

    const { headLines, tailLines, hadGap } = await readSessionWindow(handle, identity.size);
    signal?.throwIfAborted();

    const pendingUses: Array<{
      id: string;
      toolName: string;
      filePath: string;
      atMs: number;
    }> = [];
    const results = new Map<string, { isError: boolean; resultType?: string; text: string }>();

    const processLines = (lines: string[], initialCwd: string | undefined) => {
      let currentCwd = initialCwd;
      for (const line of lines) {
        if (!line) continue;
        const mayHaveCwd = line.includes('"cwd"');
        const mayHaveTool = line.includes('"tool_use"') || line.includes('"tool_result"');
        if (!mayHaveCwd && !mayHaveTool) continue;
        let record: unknown;
        try {
          record = JSON.parse(line);
        } catch {
          continue;
        }
        if (!isRecord(record)) continue;
        if (typeof record.cwd === 'string' && record.cwd) currentCwd = record.cwd;
        const atMs = typeof record.timestamp === 'string' ? parseIsoMs(record.timestamp) : identity.mtimeMs;
        const toolUseResult = isRecord(record.toolUseResult) ? record.toolUseResult : undefined;
        const resultType = typeof toolUseResult?.type === 'string' ? toolUseResult.type.toLowerCase() : undefined;
        const message = isRecord(record.message) ? record.message : undefined;
        const content = message?.content;
        if (!Array.isArray(content)) continue;

        for (const block of content) {
          if (!isRecord(block)) continue;
          if (block.type === 'tool_use' && typeof block.id === 'string' && block.id) {
            const toolName = typeof block.name === 'string' ? block.name : '';
            if (toolName !== 'Write' && toolName !== 'Edit' && toolName !== 'MultiEdit' && toolName !== 'NotebookEdit') {
              continue;
            }
            const input = isRecord(block.input) ? block.input : undefined;
            const target = typeof input?.file_path === 'string'
              ? input.file_path
              : (typeof input?.notebook_path === 'string' ? input.notebook_path : undefined);
            if (!target) continue;
            const resolved = resolveEventPath(target, currentCwd);
            if (!resolved) continue;
            pendingUses.push({
              id: block.id,
              toolName,
              filePath: resolved,
              atMs: atMs || identity.mtimeMs,
            });
          } else if (block.type === 'tool_result' && typeof block.tool_use_id === 'string' && block.tool_use_id) {
            results.set(block.tool_use_id, {
              isError: block.is_error === true,
              resultType,
              text: extractTextFromContent(block.content),
            });
          }
        }
      }
    };

    processLines(headLines, fallbackCwd);
    if (hadGap && tailLines.length > 0) {
      // Across an omitted middle window, do not assume the header cwd for relative paths until a new cwd record appears.
      processLines(tailLines, undefined);
    }

    const events: SessionMutationEvent[] = [];
    for (const use of pendingUses) {
      const res = results.get(use.id);
      if (!res || res.isError) continue;
      let isCreate = false;
      if (use.toolName === 'Write') {
        if (res.resultType === 'create') {
          isCreate = true;
        } else if (res.resultType === 'update') {
          isCreate = false;
        } else {
          isCreate = /^File created successfully\b/i.test(res.text.trim()) && !/has been updated|overwritten/i.test(res.text);
        }
      }
      events.push({
        kind: isCreate ? 'create' : 'edit',
        filePath: use.filePath,
        actor: 'claude',
        atMs: use.atMs,
        sessionKey: filePath,
      });
    }

    lruSet(sessionEventCache, filePath, { ...identity, events }, SESSION_CACHE_MAX);
    return events;
  } catch (error) {
    if (signal?.aborted) throw error;
    return [];
  } finally {
    if (handle) await handle.close().catch(() => {});
  }
}

/**
 * Walks Codex session subdirectories newest-first using bounded `fs.opendir` iteration
 * so a single large directory never enumerates unbounded entries before the entry cap engages.
 */
async function listNewestJsonlFilesBounded(
  trustedBase: string,
  dir: string,
  maxFiles: number,
  signal?: AbortSignal,
  limitDepth = 5,
): Promise<string[]> {
  const found: string[] = [];
  let visited = 0;
  async function walk(current: string, depth: number): Promise<void> {
    if (depth > limitDepth || found.length >= maxFiles || visited >= MAX_CODEX_ENTRIES_VISITED) return;
    signal?.throwIfAborted();
    try {
      await assertNoLinkedPathComponents(trustedBase, current);
    } catch {
      return;
    }
    const collected: Array<{ name: string; isDir: boolean; isFile: boolean }> = [];
    let handle: Awaited<ReturnType<typeof fs.opendir>> | undefined;
    try {
      handle = await fs.opendir(current);
      for await (const entry of handle) {
        if (visited >= MAX_CODEX_ENTRIES_VISITED) break;
        visited += 1;
        signal?.throwIfAborted();
        if (entry.isSymbolicLink()) continue;
        collected.push({ name: entry.name, isDir: entry.isDirectory(), isFile: entry.isFile() });
      }
    } catch {
      return;
    } finally {
      await handle?.close().catch(() => {});
    }
    collected.sort((a, b) => b.name.localeCompare(a.name));
    for (const entry of collected) {
      if (found.length >= maxFiles) return;
      signal?.throwIfAborted();
      const full = path.join(current, entry.name);
      if (entry.isDir) {
        await walk(full, depth + 1);
      } else if (entry.isFile && entry.name.endsWith('.jsonl')) {
        found.push(full);
      }
    }
  }
  await walk(dir, 0);
  return found;
}

async function scanCodexSessionFile(
  trustedBase: string,
  filePath: string,
  signal?: AbortSignal,
): Promise<SessionMutationEvent[]> {
  signal?.throwIfAborted();
  let handle: fs.FileHandle | undefined;
  try {
    await assertNoLinkedPathComponents(trustedBase, filePath);
    handle = await fs.open(filePath, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    const stat = await assertFileHandleMatchesPath(handle, filePath);
    await assertNoLinkedPathComponents(trustedBase, filePath);
    const identity: FileIdentity = {
      dev: stat.dev,
      ino: stat.ino,
      mtimeMs: Number(stat.mtimeMs),
      size: Number(stat.size),
    };

    // Return cached workspace-independent parsed events when file identity matches.
    const cachedEvents = sessionEventCache.get(filePath);
    if (cachedEvents && sameFileIdentity(cachedEvents, identity)) {
      return cachedEvents.events;
    }

    const { headLines, tailLines, hadGap } = await readSessionWindow(handle, identity.size);
    signal?.throwIfAborted();

    let sessionCwd: string | undefined;
    const firstLine = headLines[0] ?? '';
    try {
      const header = JSON.parse(firstLine);
      if (isRecord(header) && header.type === 'session_meta' && isRecord(header.payload) && typeof header.payload.cwd === 'string') {
        sessionCwd = header.payload.cwd;
      }
    } catch {}

    const pendingCalls: Array<{
      callId: string;
      ops: PatchOp[];
      cwd: string | undefined;
      callAtMs: number;
      explicitWriteTool?: boolean;
    }> = [];
    const outputs = new Map<string, { ok: boolean; text: string; atMs: number }>();

    const processLines = (lines: string[], initialCwd: string | undefined) => {
      let currentCwd = initialCwd;
      for (const line of lines) {
        if (!line) continue;
        const mayHaveCwd = line.includes('"cwd"');
        const mayHaveCall = line.includes('apply_patch') || line.includes('write_file') || line.includes('edit_file') || line.includes('_output');
        if (!mayHaveCwd && !mayHaveCall) continue;
        let record: unknown;
        try {
          record = JSON.parse(line);
        } catch {
          continue;
        }
        if (!isRecord(record)) continue;
        const payload = isRecord(record.payload) ? record.payload : undefined;

        if (typeof record.cwd === 'string' && record.cwd) currentCwd = record.cwd;
        if (typeof payload?.cwd === 'string' && payload.cwd) currentCwd = payload.cwd;

        if (!payload) continue;
        const atMs = typeof record.timestamp === 'string' ? parseIsoMs(record.timestamp) : identity.mtimeMs;

        if (payload.type === 'custom_tool_call_output' || payload.type === 'function_call_output') {
          if (typeof payload.call_id === 'string' && payload.call_id) {
            const parsedOutput = isCodexOutputSuccessful(payload);
            outputs.set(payload.call_id, { ...parsedOutput, atMs: atMs || identity.mtimeMs });
          }
          continue;
        }

        if (payload.type !== 'custom_tool_call' && payload.type !== 'function_call') continue;
        const callId = typeof payload.call_id === 'string' ? payload.call_id : '';
        if (!callId) continue;
        const name = typeof payload.name === 'string' ? payload.name : '';

        if (name === 'apply_patch') {
          const patchText = extractPatchString(payload.input) ?? extractPatchString(payload.arguments);
          if (!patchText) continue;
          const ops = parseApplyPatchOps(patchText);
          if (ops.length > 0) {
            pendingCalls.push({ callId, ops, cwd: currentCwd, callAtMs: atMs || identity.mtimeMs });
          }
        } else if (name === 'write_file' || name === 'edit_file') {
          const target = extractFilePathArg(payload.arguments) ?? extractFilePathArg(payload.input);
          if (!target) continue;
          pendingCalls.push({
            callId,
            ops: [{ kind: 'edit', filePath: target }],
            cwd: currentCwd,
            callAtMs: atMs || identity.mtimeMs,
            explicitWriteTool: name === 'write_file',
          });
        }
      }
    };

    processLines(headLines, sessionCwd);
    if (hadGap && tailLines.length > 0) {
      // Across an omitted middle window, omit relative paths until a tail turn supplies a fresh cwd.
      processLines(tailLines, undefined);
    }

    const events: SessionMutationEvent[] = [];
    for (const call of pendingCalls) {
      const output = outputs.get(call.callId);
      if (!output || !output.ok) continue;
      const doneAtMs = output.atMs >= call.callAtMs ? output.atMs : call.callAtMs;
      for (const op of call.ops) {
        if (op.kind === 'move') {
          const fromResolved = resolveEventPath(op.fromPath, call.cwd);
          const toResolved = resolveEventPath(op.toPath, call.cwd);
          if (fromResolved && toResolved) {
            events.push({ kind: 'move', fromPath: fromResolved, toPath: toResolved, actor: 'codex', atMs: doneAtMs, sessionKey: filePath });
          }
        } else {
          const resolved = resolveEventPath(op.filePath, call.cwd);
          if (!resolved) continue;
          if (call.explicitWriteTool) {
            const isExplicitCreate = /^File created successfully\b/i.test(output.text.trim());
            events.push({
              kind: isExplicitCreate ? 'create' : 'edit',
              filePath: resolved,
              actor: 'codex',
              atMs: doneAtMs,
              callAtMs: call.callAtMs,
              sessionKey: filePath,
            });
          } else {
            // Codex `apply_patch` `*** Add File:` can overwrite an existing file and still print `A`,
            // so always require OS birthtime verification matching [callAtMs, doneAtMs].
            events.push({
              kind: op.kind,
              filePath: resolved,
              actor: 'codex',
              atMs: doneAtMs,
              callAtMs: call.callAtMs,
              sessionKey: filePath,
              ...(op.kind === 'create' ? { needsAbsenceCheck: true } : {}),
            });
          }
        }
      }
    }

    lruSet(sessionEventCache, filePath, { ...identity, events }, SESSION_CACHE_MAX);
    return events;
  } catch (error) {
    if (signal?.aborted) throw error;
    return [];
  } finally {
    if (handle) await handle.close().catch(() => {});
  }
}

function normalizeForMatch(p: string): string {
  const resolved = path.resolve(p);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

/** Expands `/private/` symlink aliases ONLY on macOS where `/var`, `/tmp`, `/etc` link into `/private/`. */
function expandPathAliases(paths: readonly string[]): string[] {
  const out = new Set<string>();
  for (const p of paths) {
    const resolved = path.resolve(p);
    out.add(resolved);
    if (process.platform === 'darwin') {
      if (resolved.startsWith('/private/var/') || resolved.startsWith('/private/tmp/') || resolved.startsWith('/private/etc/')) {
        out.add(resolved.slice('/private'.length));
      } else if (resolved.startsWith('/var/') || resolved.startsWith('/tmp/') || resolved.startsWith('/etc/')) {
        out.add(`/private${resolved}`);
      }
    }
  }
  return Array.from(out);
}

function isWithinRoot(candidate: string, root: string): boolean {
  const rel = path.relative(root, candidate);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

function relativePosixWithin(candidate: string, root: string): string | null {
  const normCandidate = normalizeForMatch(candidate);
  const normRoot = normalizeForMatch(root);
  if (!isWithinRoot(normCandidate, normRoot)) return null;
  const rel = path.relative(normRoot, normCandidate);
  if (!rel) return null;
  const originalRel = path.relative(path.resolve(root), path.resolve(candidate));
  const chosen = originalRel && !originalRel.startsWith('..') && !path.isAbsolute(originalRel) ? originalRel : rel;
  return chosen.split(path.sep).join('/');
}

async function safeRealpath(target: string): Promise<string> {
  try {
    return await fs.realpath(target);
  } catch {
    return path.resolve(target);
  }
}

export interface RepoScopePath {
  repoName: string;
  repoPath: string;
}

/**
 * Scans Claude Code and Codex session transcripts belonging to this workspace (and its repos)
 * and returns aggregated write attribution keyed by:
 *   - `ws:<artifactPathKey(relPath)>` for workspace-level artifacts
 *   - `repo:<repoName>:<artifactPathKey(relPath)>` for repository documents
 * Coalesces concurrent scans with isolated per-subscriber cancellation so aborting one request
 * never cancels other active callers.
 */
export async function scanSessionArtifactWrites(
  workspacePath: string,
  repos: readonly RepoScopePath[] = [],
  signal?: AbortSignal,
): Promise<Map<string, AggregatedSessionWrite>> {
  signal?.throwIfAborted();
  const claudeConfigDir = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
  const codexHome = process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
  const scopeKey = JSON.stringify([
    path.resolve(workspacePath),
    repos.map((r) => [r.repoName, path.resolve(r.repoPath)]).sort(),
    claudeConfigDir,
    codexHome,
  ]);

  const cached = recentWorkspaceScans.get(scopeKey);
  if (cached && Date.now() - cached.at < WORKSPACE_SCAN_TTL_MS) {
    return cached.map;
  }

  let shared = inFlightScans.get(scopeKey);
  if (shared && shared.controller.signal.aborted) {
    inFlightScans.delete(scopeKey);
    shared = undefined;
  }
  if (!shared) {
    const controller = new AbortController();
    const entry: InFlightScan = {
      controller,
      subscribers: 0,
      promise: runWorkspaceSessionScan(workspacePath, repos, claudeConfigDir, codexHome, controller.signal)
        .then((map) => {
          lruSet(recentWorkspaceScans, scopeKey, { at: Date.now(), map }, 32);
          return map;
        })
        .finally(() => {
          if (inFlightScans.get(scopeKey) === entry) {
            inFlightScans.delete(scopeKey);
          }
        }),
    };
    inFlightScans.set(scopeKey, entry);
    shared = entry;
  }

  shared.subscribers += 1;
  const active = shared;
  let released = false;
  const releaseSubscriber = () => {
    if (released) return;
    released = true;
    active.subscribers -= 1;
    if (active.subscribers <= 0) {
      if (inFlightScans.get(scopeKey) === active) {
        inFlightScans.delete(scopeKey);
      }
      active.controller.abort();
    }
  };

  if (!signal) {
    return active.promise.finally(releaseSubscriber);
  }

  return new Promise<Map<string, AggregatedSessionWrite>>((resolve, reject) => {
    if (signal.aborted) {
      releaseSubscriber();
      reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
      return;
    }
    const onAbort = () => {
      releaseSubscriber();
      reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    active.promise.then(
      (res) => {
        signal.removeEventListener('abort', onAbort);
        releaseSubscriber();
        resolve(res);
      },
      (err) => {
        signal.removeEventListener('abort', onAbort);
        releaseSubscriber();
        reject(err);
      },
    );
  });
}

async function runWorkspaceSessionScan(
  workspacePath: string,
  repos: readonly RepoScopePath[],
  claudeConfigDir: string,
  codexHome: string,
  signal?: AbortSignal,
): Promise<Map<string, AggregatedSessionWrite>> {
  const resolvedWs = path.resolve(workspacePath);
  const realWs = await safeRealpath(resolvedWs);
  const wsRoots = expandPathAliases([resolvedWs, realWs]);
  const repoRoots = await Promise.all(
    repos.map(async (repo) => {
      const resolved = path.resolve(repo.repoPath);
      const real = await safeRealpath(resolved);
      return { repoName: repo.repoName, roots: expandPathAliases([resolved, real]) };
    }),
  );

  const targetPaths = Array.from(
    new Set([
      ...wsRoots,
      ...repoRoots.flatMap((entry) => entry.roots),
    ]),
  );

  const keyForFile = (filePath: string): string | null => {
    const candidates = expandPathAliases([filePath]);
    for (const candidate of candidates) {
      for (const repo of repoRoots) {
        for (const root of repo.roots) {
          const rel = relativePosixWithin(candidate, root);
          if (rel) return `repo:${repo.repoName}:${artifactPathKey(rel)}`;
        }
      }
    }
    for (const candidate of candidates) {
      for (const root of wsRoots) {
        const rel = relativePosixWithin(candidate, root);
        if (rel) return `ws:${artifactPathKey(rel)}`;
      }
    }
    return null;
  };

  const allEvents: SessionMutationEvent[] = [];

  // 1. Claude Code sessions (bounded directory iteration via opendir, symlink-safe)
  const claudeProjectsDir = path.join(claudeConfigDir, 'projects');
  const seenClaudeFolders = new Set<string>();
  const claudeCandidates: Array<{ filePath: string; fallbackCwd: string; mtimeMs: number }> = [];

  try {
    await assertNoLinkedPathComponents(claudeConfigDir, claudeProjectsDir);
    for (const target of targetPaths) {
      signal?.throwIfAborted();
      const folder = getClaudeProjectFolderName(target);
      if (seenClaudeFolders.has(folder)) continue;
      seenClaudeFolders.add(folder);
      const projectDir = path.join(claudeProjectsDir, folder);
      try {
        await assertNoLinkedPathComponents(claudeConfigDir, projectDir);
        const dir = await fs.opendir(projectDir);
        let inspected = 0;
        try {
          for await (const entry of dir) {
            if (inspected >= MAX_CLAUDE_DIR_ENTRIES) break;
            inspected += 1;
            signal?.throwIfAborted();
            if (entry.isSymbolicLink() || !entry.isFile() || !entry.name.endsWith('.jsonl')) continue;
            const full = path.join(projectDir, entry.name);
            try {
              const stat = await fs.lstat(full);
              claudeCandidates.push({ filePath: full, fallbackCwd: target, mtimeMs: stat.mtimeMs });
            } catch {}
          }
        } finally {
          await dir.close().catch(() => {});
        }
      } catch {}
    }
  } catch (error) {
    if (signal?.aborted) throw error;
  }

  claudeCandidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
  for (const candidate of claudeCandidates.slice(0, MAX_CLAUDE_SESSIONS)) {
    signal?.throwIfAborted();
    allEvents.push(...(await scanClaudeSessionFile(claudeConfigDir, candidate.filePath, candidate.fallbackCwd, signal)));
  }

  // 2. Codex sessions (bounded traversal newest-first, entry-capped, scoped strictly by resolved event paths)
  const codexSessionsDir = path.join(codexHome, 'sessions');
  try {
    await assertNoLinkedPathComponents(codexHome, codexSessionsDir);
    const codexFiles = await listNewestJsonlFilesBounded(codexHome, codexSessionsDir, MAX_CODEX_FILES_CHECKED, signal);
    let matchedCount = 0;
    for (const filePath of codexFiles) {
      signal?.throwIfAborted();
      if (matchedCount >= MAX_CODEX_SESSIONS) break;
      const events = await scanCodexSessionFile(codexHome, filePath, signal);
      const scoped = events.filter((ev) =>
        ev.kind === 'move' ? Boolean(keyForFile(ev.fromPath) || keyForFile(ev.toPath)) : Boolean(keyForFile(ev.filePath)),
      );
      if (scoped.length > 0) {
        matchedCount += 1;
        allEvents.push(...scoped);
      }
    }
  } catch (error) {
    if (signal?.aborted) throw error;
  }

  allEvents.sort((a, b) => a.atMs - b.atMs);
  const state = new Map<string, AggregatedSessionWrite>();
  const confirmedDeletedBySession = new Map<string, string>();

  for (const event of allEvents) {
    if (event.kind === 'move') {
      const fromKey = keyForFile(event.fromPath);
      const toKey = keyForFile(event.toPath);
      const carried = fromKey ? state.get(fromKey) : undefined;
      if (fromKey) {
        state.delete(fromKey);
        if (event.sessionKey) confirmedDeletedBySession.set(fromKey, event.sessionKey);
      }
      if (!toKey) continue;
      confirmedDeletedBySession.delete(toKey);
      state.set(toKey, {
        ...(carried?.author ? { author: carried.author } : {}),
        ...(carried?.authorNeedsAbsenceCheck ? { authorNeedsAbsenceCheck: true } : {}),
        ...(carried?.firstCallAtMs ? { firstCallAtMs: carried.firstCallAtMs } : {}),
        firstAtMs: carried?.firstAtMs ?? 0,
        updatedBy: event.actor,
        lastAtMs: event.atMs,
      });
      continue;
    }

    const key = keyForFile(event.filePath);
    if (!key) continue;

    if (event.kind === 'delete') {
      state.delete(key);
      if (event.sessionKey) confirmedDeletedBySession.set(key, event.sessionKey);
      continue;
    }

    const current = state.get(key);
    if (event.kind === 'create') {
      const deletedBy = confirmedDeletedBySession.get(key);
      const wasDeletedInSameSession = Boolean(event.sessionKey && deletedBy === event.sessionKey);
      confirmedDeletedBySession.delete(key);
      // Always keep `authorNeedsAbsenceCheck` when `event.needsAbsenceCheck` is true (Codex `Add File`),
      // so neither another transcript's delete nor a human recreation between delete and add can bypass birthtime verification.
      if (current && !wasDeletedInSameSession) {
        state.set(key, {
          ...current,
          updatedBy: event.actor,
          lastAtMs: event.atMs,
        });
      } else {
        state.set(key, {
          author: event.actor,
          ...(event.needsAbsenceCheck ? { authorNeedsAbsenceCheck: true } : {}),
          ...(event.callAtMs ? { firstCallAtMs: event.callAtMs } : {}),
          firstAtMs: event.atMs,
          updatedBy: event.actor,
          lastAtMs: event.atMs,
        });
      }
    } else {
      confirmedDeletedBySession.delete(key);
      state.set(key, {
        ...(current?.author ? { author: current.author } : {}),
        ...(current?.authorNeedsAbsenceCheck ? { authorNeedsAbsenceCheck: true } : {}),
        ...(current?.firstCallAtMs ? { firstCallAtMs: current.firstCallAtMs } : {}),
        firstAtMs: current?.firstAtMs ?? 0,
        updatedBy: event.actor,
        lastAtMs: event.atMs,
      });
    }
  }

  return state;
}

// ─── Clean committed repository doc Git author lookup ───────────────────────

async function getRepoGitUser(repoPath: string, signal?: AbortSignal): Promise<{ name?: string; email?: string }> {
  try {
    const [nameRes, emailRes] = await Promise.all([
      execa('git', ['config', '--get', 'user.name'], { cwd: repoPath, timeout: GIT_TIMEOUT_MS, cancelSignal: signal, reject: false }),
      execa('git', ['config', '--get', 'user.email'], { cwd: repoPath, timeout: GIT_TIMEOUT_MS, cancelSignal: signal, reject: false }),
    ]);
    return {
      name: nameRes.exitCode === 0 ? nameRes.stdout.trim() || undefined : undefined,
      email: emailRes.exitCode === 0 ? emailRes.stdout.trim().toLowerCase() || undefined : undefined,
    };
  } catch (error) {
    if (signal?.aborted) throw error;
    return {};
  }
}

function mapGitCommitAuthor(rawName: string, rawEmail: string, gitUser: { name?: string; email?: string }): string | undefined {
  const emailMatches = Boolean(gitUser.email && rawEmail && rawEmail.trim().toLowerCase() === gitUser.email);
  const nameMatches = Boolean(!gitUser.email && gitUser.name && rawName && rawName.trim().toLowerCase() === gitUser.name.toLowerCase());
  return emailMatches || nameMatches ? 'user' : normalizeArtifactAuthor(rawName);
}

/**
 * Resolves the latest Git commit author for a single literal repository path ONLY when the path is
 * live-verified as tracked and clean (`--literal-pathspecs`, caches raw commit identity before user mapping).
 */
export async function resolveCleanGitDocAuthor(
  repoPath: string,
  relPath: string,
  signal?: AbortSignal,
): Promise<string | undefined> {
  signal?.throwIfAborted();
  try {
    const [tracked, status] = await Promise.all([
      execa('git', ['--no-optional-locks', '--literal-pathspecs', 'ls-files', '--error-unmatch', '--', relPath], {
        cwd: repoPath, timeout: GIT_TIMEOUT_MS, cancelSignal: signal, reject: false,
      }),
      execa('git', ['--no-optional-locks', '--literal-pathspecs', 'status', '--porcelain=v1', '--', relPath], {
        cwd: repoPath, timeout: GIT_TIMEOUT_MS, cancelSignal: signal, reject: false,
      }),
    ]);
    if (tracked.exitCode !== 0 || status.exitCode !== 0 || status.stdout.trim().length > 0) {
      return undefined;
    }

    const log = await execa(
      'git',
      ['--no-optional-locks', '--literal-pathspecs', 'log', '-1', '--format=%H%x00%an%x00%ae', '--', relPath],
      { cwd: repoPath, timeout: GIT_TIMEOUT_MS, cancelSignal: signal, reject: false },
    );
    if (log.exitCode !== 0 || !log.stdout.trim()) return undefined;
    const [commitOid = '', rawName = '', rawEmail = ''] = log.stdout.trim().split('\0');
    if (!commitOid) return undefined;

    const commitCacheKey = `${repoPath}\0${commitOid}`;
    let raw = gitCommitRawCache.get(commitCacheKey);
    if (!raw) {
      raw = { rawName, rawEmail };
      lruSet(gitCommitRawCache, commitCacheKey, raw, GIT_COMMIT_CACHE_MAX);
    }

    const gitUser = await getRepoGitUser(repoPath, signal);
    return mapGitCommitAuthor(raw.rawName, raw.rawEmail, gitUser);
  } catch (error) {
    if (signal?.aborted) throw error;
    return undefined;
  }
}

/**
 * Bounded repository-level Git author map for clean tracked files using NUL-delimited raw paths (`-z`)
 * so non-ASCII filenames (e.g. `résumé.md`) and binary docs (`PDF`/images) match author searches cleanly.
 */
export async function resolveRepoCleanGitAuthors(
  repoPath: string,
  relPaths: readonly string[],
  signal?: AbortSignal,
): Promise<Map<string, string>> {
  const result = new Map<string, string>();
  if (relPaths.length === 0) return result;
  signal?.throwIfAborted();
  try {
    const [statusRes, trackedRes, gitUser] = await Promise.all([
      execa('git', ['--no-optional-locks', 'status', '--porcelain=v1', '-z', '-uall'], {
        cwd: repoPath, stripFinalNewline: false, maxBuffer: 4 * 1024 * 1024, timeout: GIT_TIMEOUT_MS, cancelSignal: signal, reject: false,
      }),
      execa('git', ['--no-optional-locks', 'ls-files', '-z'], {
        cwd: repoPath, stripFinalNewline: false, maxBuffer: 4 * 1024 * 1024, timeout: GIT_TIMEOUT_MS, cancelSignal: signal, reject: false,
      }),
      getRepoGitUser(repoPath, signal),
    ]);
    if (statusRes.exitCode !== 0 || trackedRes.exitCode !== 0) return result;

    const dirty = new Set(parsePorcelainZ(statusRes.stdout).map((e) => artifactPathKey(e.path)));
    const tracked = new Set(trackedRes.stdout.split('\0').filter(Boolean).map((p) => artifactPathKey(p)));

    const cleanWanted = new Set<string>();
    for (const rel of relPaths) {
      const key = artifactPathKey(rel);
      if (tracked.has(key) && !dirty.has(key)) {
        cleanWanted.add(key);
      }
    }
    if (cleanWanted.size === 0) return result;

    // NUL-delimited raw paths (`-z` + `core.quotepath=false`) handle spaces, quotes, and UTF-8 names losslessly.
    const logRes = await execa(
      'git',
      ['--no-optional-locks', '-c', 'core.quotepath=false', 'log', '-n', '250', '--name-only', '-z', '--format=%x1e%an%x00%ae'],
      { cwd: repoPath, stripFinalNewline: false, maxBuffer: 4 * 1024 * 1024, timeout: GIT_TIMEOUT_MS, cancelSignal: signal, reject: false },
    );
    if (logRes.exitCode === 0 && logRes.stdout) {
      const records = logRes.stdout.split('\x1e');
      for (const rec of records) {
        if (!rec) continue;
        const parts = rec.split('\0');
        const rawName = parts[0] ?? '';
        const rawEmail = parts[1] ?? '';
        const currentAuthor = mapGitCommitAuthor(rawName, rawEmail, gitUser);
        if (!currentAuthor) continue;
        for (let i = 2; i < parts.length; i++) {
          const part = parts[i];
          if (!part) continue;
          // Git emits a single `\n` right after `--format=...%x00` before the first `--name-only` path;
          // strip only that exact separator so filenames with leading/trailing spaces stay distinct.
          const rawPath = i === 2 && part.startsWith('\n') ? part.slice(1) : part;
          if (!rawPath || rawPath === '\n') continue;
          const key = artifactPathKey(rawPath);
          if (cleanWanted.has(key) && !result.has(key)) {
            result.set(key, currentAuthor);
            if (result.size >= cleanWanted.size) return result;
          }
        }
      }
    }
    return result;
  } catch (error) {
    if (signal?.aborted) throw error;
    return result;
  }
}

// ─── Deterministic Authorship Resolution ────────────────────────────────────

export function resolveArtifactAuthorship(input: {
  frontmatterAuthor?: string;
  generated?: boolean;
  storeEntry?: ArtifactAuthorEntry;
  sessionWrite?: AggregatedSessionWrite;
  gitAuthor?: string;
  currentFile?: CurrentFileStats;
}): ResolvedArtifactAuthorship {
  const fmAuthor = normalizeArtifactAuthor(input.frontmatterAuthor);

  // If the store entry is bound to a specific OS file inode and the file on disk now has a different inode
  // (external delete + recreate), ignore the stale entry for the deleted file.
  let effectiveStore = input.storeEntry;
  if (
    effectiveStore?.fileDev
    && effectiveStore?.fileIno
    && input.currentFile?.dev !== undefined
    && input.currentFile?.ino !== undefined
    && (effectiveStore.fileDev !== String(input.currentFile.dev) || effectiveStore.fileIno !== String(input.currentFile.ino))
  ) {
    effectiveStore = undefined;
  }

  const storeAuthor = normalizeArtifactAuthor(effectiveStore?.author);
  const storeUpdatedBy = normalizeArtifactAuthor(effectiveStore?.updatedBy);
  const storeCreatedMs = parseIsoMs(effectiveStore?.createdAt);
  const storeUpdatedMs = parseIsoMs(effectiveStore?.updatedAt);
  const storeCreatedConfirmed = Boolean(effectiveStore?.createdConfirmed);
  // Keep generation cutoff even if the file inode changed (external recreation after move/create still invalidates earlier sessions).
  const generationCutoffMs = Math.max(
    parseIsoMs(input.storeEntry?.generationCutoffAt),
    input.storeEntry?.createdConfirmed ? parseIsoMs(input.storeEntry?.createdAt) : 0,
  );

  // Ignore any session events at or before the current file generation's cutoff (confirmed create or move destination).
  const rawSession = input.sessionWrite;
  const sessionFirstMs = rawSession?.firstAtMs ?? 0;
  const sessionLastMs = rawSession?.lastAtMs ?? 0;
  const sessionStaleByCutoff = Boolean(generationCutoffMs > 0 && sessionLastMs > 0 && sessionLastMs <= generationCutoffMs);
  const sessionAuthorCut = Boolean(generationCutoffMs > 0 && sessionFirstMs > 0 && sessionFirstMs <= generationCutoffMs);

  let sessionAuthor = sessionStaleByCutoff || sessionAuthorCut ? undefined : normalizeArtifactAuthor(rawSession?.author);
  const sessionUpdatedBy = sessionStaleByCutoff ? undefined : normalizeArtifactAuthor(rawSession?.updatedBy);

  // When a Codex `Add File` had no prior in-session delete proof, fail closed unless OS birthtime
  // confirms the file was newly created during the Add File window (overwrites keep the older birthtime).
  if (sessionAuthor && rawSession?.authorNeedsAbsenceCheck) {
    const birth = input.currentFile?.birthtimeMs ?? 0;
    const winStart = (rawSession.firstCallAtMs || sessionFirstMs) - 2_000;
    const winEnd = sessionFirstMs + BIRTHTIME_CREATION_TOLERANCE_MS;
    const verifiedCreated = birth > 0 && sessionFirstMs > 0 && birth >= winStart && birth <= winEnd;
    if (!verifiedCreated) {
      sessionAuthor = undefined;
    }
  }

  // Pick the most recent verified editor by timestamp BEFORE checking whether it duplicates `author`.
  let latestEditor: string | undefined;
  if (storeUpdatedBy && sessionUpdatedBy) {
    latestEditor = sessionLastMs > storeUpdatedMs ? sessionUpdatedBy : storeUpdatedBy;
  } else {
    latestEditor = storeUpdatedBy ?? sessionUpdatedBy;
  }

  let author: string | undefined;
  let updatedBy: string | undefined;

  if (fmAuthor) {
    author = fmAuthor;
    updatedBy = latestEditor;
  } else if (input.generated) {
    author = 'contextspace';
  } else if (storeAuthor || storeUpdatedBy || sessionAuthor || sessionUpdatedBy) {
    if (storeAuthor && sessionAuthor) {
      if (storeCreatedConfirmed) {
        author = sessionFirstMs > Math.max(storeCreatedMs, storeUpdatedMs) ? sessionAuthor : storeAuthor;
      } else if (sessionFirstMs > 0 && storeCreatedMs > 0 && sessionFirstMs < storeCreatedMs) {
        author = sessionAuthor;
      } else {
        author = storeAuthor;
      }
    } else {
      author = storeAuthor ?? sessionAuthor;
    }
    updatedBy = latestEditor;
  } else if (input.gitAuthor) {
    author = normalizeArtifactAuthor(input.gitAuthor);
  }

  if (author && updatedBy && author.toLowerCase() === updatedBy.toLowerCase()) {
    updatedBy = undefined;
  }

  return {
    ...(author ? { author } : {}),
    ...(updatedBy ? { updatedBy } : {}),
  };
}
