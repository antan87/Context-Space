import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { z } from 'zod';
import { assertFileHandleMatchesPath, assertNoLinkedPathComponents, atomicWriteFile, readFileHandleAtMost } from '../../utils/fs-safety.js';
import { assertWorkspacePathActive } from '../workspace/workspace.js';
import { getConfigDir } from '../workspace/config.js';
import { acquireLock, getErrorCode } from '../../utils/locks.js';
import { documentEditability, openableDocumentName } from './root-documents.js';

export const DOCUMENT_DRAFT_LIMIT = 2 * 1024 * 1024;
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const revision = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER - 1);
export const documentDraftWriteIds = z.object({
  writeId: z.string().uuid().optional(),
  pendingWriteId: z.string().uuid().optional(),
});
const documentFields = z.object({
  name: z.string().min(1).max(4096),
  draft: z.string(),
  baseContent: z.string(),
  baseRevision: z.string().regex(/^[a-f0-9]{64}$/i).optional(),
  baseModifiedAt: z.string().max(64).optional(),
});
export const documentDraftInput = documentFields.merge(documentDraftWriteIds).extend({ expectedDraftRevision: revision.optional() });
const metadata = z.object({
  name: documentFields.shape.name,
  draftRevision: revision.positive(),
  updatedAt: z.string().datetime(),
  writeId: documentDraftWriteIds.shape.writeId,
});
const recordSchema = z.union([
  metadata.extend({ deleted: z.literal(true) }),
  documentFields.merge(metadata),
]);
type DraftRecord = z.infer<typeof recordSchema>;
type Draft = Omit<Exclude<DraftRecord, { deleted: true }>, 'writeId'>;

export class DraftPathError extends Error {}

export class StaleDocumentDraftError extends Error {
  constructor(readonly currentDraftRevision: number, readonly retired: boolean) {
    super('This draft changed in another window.');
  }
}

function checkedName(root: string, name: string) {
  try {
    documentFields.shape.name.parse(name);
    if (openableDocumentName(name) !== name || !documentEditability(root, name).editable
      || (process.platform === 'win32' && name.split('/').some((segment) => /[. ]$/.test(segment)))) {
      throw new Error();
    }
  } catch {
    throw new DraftPathError('Choose an editable workspace document with a canonical relative path.');
  }
}

// Resolve existing ancestors before creating anything. The configured brand home may itself be a link.
async function canonicalLocation(target: string): Promise<string> {
  try {
    return await fs.realpath(target);
  } catch (error) {
    if (getErrorCode(error) !== 'ENOENT') throw error;
    const parent = path.dirname(target);
    if (parent === target) throw error;
    if ((await fs.lstat(target).catch((err) => {
      if (getErrorCode(err) !== 'ENOENT') throw err;
    }))?.isSymbolicLink()) throw new Error('The local draft location is unavailable.');
    return path.join(await canonicalLocation(parent), path.basename(target));
  }
}

async function location(workspaceRoot: string) {
  const root = await fs.realpath(workspaceRoot);
  const config = await canonicalLocation(path.resolve(getConfigDir()));
  const dir = path.join(config, 'document-drafts', hash(root));
  const relative = path.relative(root, dir);
  if (!relative || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`))) {
    throw new Error('The local draft store must be outside the workspace.');
  }
  if (await canonicalLocation(dir) !== dir) throw new Error('The local draft location is linked.');
  return { root, dir };
}

async function readRecord(file: string): Promise<DraftRecord | undefined> {
  let handle: fs.FileHandle;
  try {
    handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  } catch (error) {
    if (getErrorCode(error) === 'ENOENT') return undefined;
    throw error;
  }
  try {
    await assertFileHandleMatchesPath(handle, file);
    const bytes = await readFileHandleAtMost(handle, DOCUMENT_DRAFT_LIMIT + 1);
    if (bytes.length > DOCUMENT_DRAFT_LIMIT) throw new Error('Local draft record is too large.');
    const parsed = recordSchema.safeParse(JSON.parse(bytes.toString('utf8')));
    if (!parsed.success) throw new Error('Invalid local draft record.');
    const record = parsed.data;
    if (path.basename(file) !== `${hash(record.name)}.json`) throw new Error('Local draft record has the wrong name.');
    return record;
  } finally {
    await handle.close();
  }
}

export async function listDocumentDrafts(workspaceRoot: string): Promise<{ drafts: Draft[]; retiredRevisions: Record<string, number> }> {
  const { root, dir } = await location(workspaceRoot);
  const drafts: Draft[] = [];
  const retiredRevisions: Record<string, number> = Object.create(null);
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch((error) => {
    if (getErrorCode(error) === 'ENOENT') return [];
    throw error;
  });
  for (const entry of entries) {
    if (!entry.isFile() || !/^[a-f0-9]{64}\.json$/.test(entry.name)) continue;
    try {
      const record = await readRecord(path.join(dir, entry.name));
      if (!record) continue;
      checkedName(root, record.name);
      await assertNoLinkedPathComponents(root, path.join(root, record.name));
      if ('deleted' in record) retiredRevisions[record.name] = record.draftRevision;
      else {
        const { writeId: _, ...draft } = record;
        drafts.push(draft);
      }
    } catch {
      // A damaged entry or a path that has since become guarded must not prevent other drafts from opening.
    }
  }
  return { drafts, retiredRevisions };
}

async function changeDraft<T>(workspaceRoot: string, name: string, change: (file: string, record?: DraftRecord) => Promise<T>) {
  const { root, dir } = await location(workspaceRoot);
  checkedName(root, name);
  try {
    await assertNoLinkedPathComponents(root, path.join(root, name));
  } catch {
    throw new DraftPathError('Choose a workspace document without linked path components.');
  }
  await assertWorkspacePathActive(root, 'change local document drafts');
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, `${hash(name)}.json`);
  const release = await acquireLock(`${file}.lock`, {
    staleMs: 60_000, timeoutMs: 2_000, timeoutMessage: 'The local draft is busy. Try again.',
  });
  try {
    await assertWorkspacePathActive(root, 'change local document drafts');
    checkedName(root, name);
    return await change(file, await readRecord(file));
  } finally {
    await release();
  }
}

export async function saveDocumentDraft(workspaceRoot: string, input: z.input<typeof documentDraftInput>) {
  const { expectedDraftRevision = 0, pendingWriteId, ...fields } = documentDraftInput.parse(input);
  if (Buffer.byteLength(JSON.stringify(fields)) >= DOCUMENT_DRAFT_LIMIT) throw new RangeError('Local drafts are limited to 2 MiB.');
  return changeDraft(workspaceRoot, fields.name, async (file, current) => {
    const currentRevision = current?.draftRevision ?? 0;
    if (!matchesFence(current, expectedDraftRevision, pendingWriteId)) {
      throw new StaleDocumentDraftError(currentRevision, Boolean(current && 'deleted' in current));
    }
    const record = { ...fields, draftRevision: revision.positive().parse(currentRevision + 1), updatedAt: new Date().toISOString() };
    const body = JSON.stringify(record);
    if (Buffer.byteLength(body) > DOCUMENT_DRAFT_LIMIT) throw new RangeError('Local drafts are limited to 2 MiB.');
    await atomicWriteFile(file, body, undefined, { mode: 0o600, renameOnly: true });
    return { draftRevision: record.draftRevision, updatedAt: record.updatedAt };
  });
}

function matchesFence(current: DraftRecord | undefined, expected: number, pendingWriteId?: string) {
  const actual = current?.draftRevision ?? 0;
  // An unload flush can pass its own unacknowledged request in transit. Either
  // arrival order is safe, but an intervening write by another window still conflicts.
  return actual === expected || (actual === expected + 1 && pendingWriteId !== undefined && current?.writeId === pendingWriteId);
}

export async function deleteDocumentDraft(
  workspaceRoot: string, name: string, expectedDraftRevision = 0, ids: z.input<typeof documentDraftWriteIds> = {},
) {
  revision.parse(expectedDraftRevision);
  const { writeId, pendingWriteId } = documentDraftWriteIds.parse(ids);
  return changeDraft(workspaceRoot, name, async (file, current) => {
    const currentDraftRevision = current?.draftRevision ?? 0;
    if (!matchesFence(current, expectedDraftRevision, pendingWriteId)) return { deleted: false, stale: true, currentDraftRevision };
    const deleted = Boolean(current && !('deleted' in current));
    if (!deleted && !pendingWriteId) return { deleted: false, currentDraftRevision };
    // Retire the bytes while retaining the fence across backend restarts and later recreations.
    const retired = { name, deleted: true, draftRevision: revision.positive().parse(currentDraftRevision + 1), updatedAt: new Date().toISOString(), writeId };
    await atomicWriteFile(file, JSON.stringify(retired), undefined, { mode: 0o600, renameOnly: true });
    return { deleted, currentDraftRevision: retired.draftRevision };
  });
}
