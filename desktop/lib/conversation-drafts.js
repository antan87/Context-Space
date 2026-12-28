/** Desktop draft persistence, kept free of Electron imports for testing. */
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

function read(file) {
  try {
    return readFileSync(file, 'utf8');
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    throw error;
  }
}

function collection(raw) {
  const value = raw === null ? {} : JSON.parse(raw);
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid draft file');
  return value;
}

function replace(file, drafts) {
  if (!Object.keys(drafts).length) {
    rmSync(file, { force: true });
    return;
  }
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temp, JSON.stringify(drafts), { mode: 0o600, flag: 'wx' });
    renameSync(temp, file);
  } finally {
    rmSync(temp, { force: true });
  }
}

/**
 * A write contains only changed entries. Moves batch their set and delete so that
 * both survive or both fail. False means failure, null means a missing file.
 *
 * @param {string} directory
 * @param {unknown} workspace
 * @param {Record<string, any> | null} [changes]
 * @param {(message: string) => void} [report]
 * @param {Record<string, unknown>} [recoveries]
 */
export function conversationDraftsReply(directory, workspace, changes, report = (_message) => {}, recoveries = {}) {
  if (typeof workspace !== 'string' || workspace.length > 8192) return null;
  const file = path.join(directory, createHash('sha256').update(workspace).digest('hex') + '.json');
  const journal = file + '.pending';
  try {
    if (changes === null) {
      rmSync(file, { force: true });
      rmSync(journal, { force: true });
      return true;
    }
    if (changes !== undefined && (typeof changes !== 'object' || Array.isArray(changes))) return null;
    if (Object.entries(changes ?? {}).some(([key, draft]) => key.length > 8192 ||
      (draft !== null && (typeof draft?.text !== 'string' || draft.text.length > 100_000 || JSON.stringify(draft).length > 650_000)))) return false;
    if (!recoveries || typeof recoveries !== 'object' || Array.isArray(recoveries) ||
      Object.entries(recoveries).some(([key, id]) => !Object.hasOwn(changes ?? {}, key) ||
        typeof id !== 'string' || !/^draft-recovery:[a-z0-9-]{1,64}$/.test(id))) return false;
    const stored = collection(read(journal));
    const versioned = stored.version === 1;
    const pending = { ...(versioned ? stored.changes : stored), ...changes };
    const protectedEntries = { ...(versioned ? stored.recoveries : {}), ...recoveries };
    const merged = Object.create(null);
    try {
      const raw = read(file);
      if (changes === undefined && !Object.keys(pending).length) return raw;
      Object.assign(merged, collection(raw));
      for (const [key, draft] of Object.entries(pending)) {
        const recovery = Object.hasOwn(protectedEntries, key) && protectedEntries[key];
        const original = merged[key];
        // The journal may replay after the file was replaced. Keep the same
        // recovery entry and avoid treating the already-applied edit as older.
        if (recovery && original && !Object.hasOwn(merged, recovery) &&
          JSON.stringify(original) !== JSON.stringify(draft)) merged[recovery] = original;
        if (draft === null) delete merged[key];
        else merged[key] = draft;
      }
      replace(file, merged);
      rmSync(journal, { force: true });
      return changes === undefined ? JSON.stringify(merged) : true;
    } catch (error) {
      if (!Object.keys(pending).length) throw error;
      report(error?.code ?? 'Draft access failed');
      if (changes === undefined) {
        for (const [key, draft] of Object.entries(pending)) if (draft !== null) merged[key] = draft;
        return { unsaved: JSON.stringify(merged) };
      }
      // A blocked draft file can outlive the renderer and even an app restart.
      replace(journal, Object.keys(protectedEntries).length
        ? { version: 1, changes: pending, recoveries: protectedEntries }
        : pending);
      return false;
    }
  } catch (error) {
    report(error?.code ?? 'Draft access failed');
    return false;
  }
}

export function draftsReply(userData, kind, workspace, changes, report, recoveries) {
  if (kind !== 'conversation' && kind !== 'line-note') return null;
  return conversationDraftsReply(path.join(userData, kind + '-drafts'), workspace, changes, report, recoveries);
}
