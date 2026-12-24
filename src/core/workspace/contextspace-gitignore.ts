/**
 * Shared, lock-coordinated updater for `.contextspace/.gitignore`.
 * Coordinates artifact-authors, line-notes, and plan-migrate through one dedicated
 * `.contextspace/.gitignore.lock` using bounded, verified no-follow descriptor reads
 * and rename-only atomic commits.
 */
import * as fs from 'node:fs/promises';
import { constants } from 'node:fs';
import * as path from 'node:path';
import { assertFileHandleMatchesPath, assertNoLinkedPathComponents, atomicWriteFile, readFileHandleAtMost } from '../../utils/fs-safety.js';
import { acquireLock } from '../../utils/locks.js';

export const CONTEXTSPACE_GITIGNORE_MAX_BYTES = 64 * 1024;

export class ContextSpaceGitignoreCapError extends Error {
  constructor(message = '.contextspace/.gitignore exceeds the 64 KiB safety limit and cannot be safely updated.') {
    super(message);
    this.name = 'ContextSpaceGitignoreCapError';
  }
}

/**
 * Reads raw bytes of `.contextspace/.gitignore` with no-follow handle verification and the 64 KiB cap.
 * Preserves exact bytes (including any UTF-8 BOM) for hashing/archival.
 * Returns `null` when absent; throws `ContextSpaceGitignoreCapError` when exceeding the cap.
 */
export async function readContextSpaceGitignoreBytesBounded(root: string): Promise<Buffer | null> {
  const ignorePath = path.join(root, '.contextspace', '.gitignore');
  let handle: fs.FileHandle | undefined;
  try {
    await assertNoLinkedPathComponents(root, ignorePath);
    handle = await fs.open(ignorePath, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    await assertFileHandleMatchesPath(handle, ignorePath);
    await assertNoLinkedPathComponents(root, ignorePath);
    const bytes = await readFileHandleAtMost(handle, CONTEXTSPACE_GITIGNORE_MAX_BYTES + 1);
    if (bytes.length > CONTEXTSPACE_GITIGNORE_MAX_BYTES) {
      throw new ContextSpaceGitignoreCapError();
    }
    return Buffer.from(bytes);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  } finally {
    if (handle) await handle.close().catch(() => {});
  }
}

/** Decodes `.contextspace/.gitignore` preserving BOM (`ignoreBOM: true`) so round-trips never alter bytes. */
export async function readContextSpaceGitignoreBounded(root: string): Promise<string | null> {
  const bytes = await readContextSpaceGitignoreBytesBounded(root);
  if (bytes === null) return null;
  return new TextDecoder('utf-8', { fatal: false, ignoreBOM: true }).decode(bytes);
}

/**
 * Runs a coordinated transformation on `.contextspace/.gitignore` under `.contextspace/.gitignore.lock`.
 * Returning `null` removes the file; returning `undefined` leaves it untouched; returning a string writes it rename-only.
 * Enforces the 64 KiB cap on BOTH reads and writes so no writer can cross the safety limit.
 */
export async function updateContextSpaceGitignore(
  root: string,
  transform: (current: string | null) => Promise<string | null | undefined> | string | null | undefined,
): Promise<void> {
  const dir = path.join(root, '.contextspace');
  const ignore = path.join(dir, '.gitignore');
  const lock = `${ignore}.lock`;
  await assertNoLinkedPathComponents(root, dir);
  await fs.mkdir(dir, { recursive: true });
  await assertNoLinkedPathComponents(root, ignore);
  await assertNoLinkedPathComponents(root, lock);

  const release = await acquireLock(lock, {
    staleMs: 30_000,
    timeoutMs: 10_000,
    timeoutMessage: 'Another writer is updating .contextspace/.gitignore. Retry.',
  });
  try {
    const current = await readContextSpaceGitignoreBounded(root);
    const next = await transform(current);
    if (next === undefined) return;
    if (next === null) {
      await assertNoLinkedPathComponents(root, ignore);
      await fs.unlink(ignore).catch((e: NodeJS.ErrnoException) => {
        if (e.code !== 'ENOENT') throw e;
      });
      return;
    }
    if (Buffer.byteLength(next, 'utf8') > CONTEXTSPACE_GITIGNORE_MAX_BYTES) {
      throw new ContextSpaceGitignoreCapError();
    }
    await atomicWriteFile(ignore, next, () => assertNoLinkedPathComponents(root, ignore), { renameOnly: true });
  } finally {
    await release();
  }
}

/**
 * Conservatively verifies whether `required` is guaranteed to remain active at EOF:
 * leading spaces are preserved, comments are skipped, and ANY later `!` negation line
 * (including arbitrary glob negations like `!artifact-*.json`) invalidates earlier matches
 * so the final rule is appended once at EOF where last-match-wins guarantees Git ignores it.
 */
function isRuleEffectivelyIgnored(lines: readonly string[], required: string): boolean {
  let ignored = false;
  for (let i = 0; i < lines.length; i++) {
    const raw = i === 0 ? lines[i]!.replace(/^\uFEFF/, '') : lines[i]!;
    const line = raw.replace(/\r$/, '');
    if (!line || line.startsWith('#')) continue;
    if (line === required || line === `/${required}`) {
      ignored = true;
    } else if (line.startsWith('!')) {
      ignored = false;
    }
  }
  return ignored;
}

/**
 * Idempotently ensures every required ignore pattern is effectively ignored at the end of
 * `.contextspace/.gitignore` (appending rules that are missing or followed by any `!` negation).
 */
export async function ensureContextSpaceGitignoreEntries(root: string, requiredLines: readonly string[]): Promise<void> {
  if (requiredLines.length === 0) return;
  await updateContextSpaceGitignore(root, (current) => {
    const lines = (current ?? '').split('\n');
    const missing = requiredLines.filter((rule) => !isRuleEffectivelyIgnored(lines, rule));
    if (missing.length === 0) return undefined;
    const base = current ?? '';
    const prefix = base && !base.endsWith('\n') ? `${base}\n` : base;
    return `${prefix}${missing.join('\n')}\n`;
  });
}
