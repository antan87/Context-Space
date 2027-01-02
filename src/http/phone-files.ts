/**
 * @module http/phone-files
 * What a phone may see of the files of a workspace: what was written for the work, and the files in its chat. And what it
 * may see of the usage of the AI accounts: no plan, name or address.
 */

import type { AccountUsageReader } from '../agent/account-usage.js';
import { readConversationFile, saveConversationFileAsync } from '../agent/conversation-files.js';
import type { ConversationFile } from '../agent/conversation-types.js';
import { buildDocumentCatalog } from '../core/documents/document-catalog.js';
import { documentTypeOf, openRootDocumentForStream } from '../core/documents/root-documents.js';
import type { ChatsOptions } from '../mobile/chats.js';

const MAX_ARTIFACTS = 300;
/** The same as the reader on the computer. */
const MAX_ARTIFACT_BYTES = 25 * 1024 * 1024;
/** Asking every account starts their programs, so a phone that asks again soon gets the same answer. */
const CHECK_AGAIN_MS = 5 * 60_000;
/** When an account could not be read, the person may try again sooner. */
const TRY_AGAIN_MS = 30_000;

/** What the computer lists as "For the AI", and folders that are out of sight there. */
const forTheAi = (file: string) => file.split('/').some((part) => part.startsWith('.'))
  || /^(?:agents|claude|gemini|plan|contextspace-knowledge)\.md$/i.test(file);

const typeOf = (name: string): { kind: ReturnType<NonNullable<ChatsOptions['files']>['typeOf']>['kind']; mime?: string } => documentTypeOf(name) ?? { kind: 'download' };

export function phoneFiles(scopeOf: (cwd: string) => Promise<{ repoFolders: string[] }>): NonNullable<ChatsOptions['files']> {
  return {
    typeOf: (name, picture) => picture ? { kind: 'image', mime: picture } : typeOf(name),
    list: async (cwd) => {
      const { items } = await buildDocumentCatalog(cwd, await scopeOf(cwd));
      const shown = items.filter(({ path, evidence }) => !evidence && !forTheAi(path))
        // What stands by itself first, so that a long list never leaves it out for a part of something.
        .sort((a, b) => Number(Boolean(a.partOf)) - Number(Boolean(b.partOf)) || Date.parse(b.modifiedAt) - Date.parse(a.modifiedAt));
      return {
        more: shown.length > MAX_ARTIFACTS,
        artifacts: shown.slice(0, MAX_ARTIFACTS).map(({ path, name, title, excerpt, size, modifiedAt, partOf }) => ({
          path, name, title, excerpt, size, at: Date.parse(modifiedAt) || 0, ...(partOf ? { partOf } : {}),
        })),
      };
    },
    about: async (cwd, path) => {
      const { handle, size, modifiedAt } = await openRootDocumentForStream(cwd, path);
      await handle.close();
      return { size, at: Date.parse(modifiedAt) || 0 };
    },
    read: async (cwd, file, from, most) => {
      if (file.id !== undefined) {
        const found = await readConversationFile(cwd, file.id, file.name);
        return found && { bytes: found.bytes.subarray(from, from + most), size: found.bytes.length, version: file.id };
      }
      const { handle, size, modifiedAt } = await openRootDocumentForStream(cwd, file.path);
      try {
        if (size > MAX_ARTIFACT_BYTES) return null;
        const bytes = Buffer.alloc(Math.max(0, Math.min(most, size - from)));
        let read = 0;
        while (read < bytes.length) {
          const { bytesRead } = await handle.read(bytes, read, bytes.length - read, from + read);
          if (!bytesRead) break;
          read += bytesRead;
        }
        return { bytes: bytes.subarray(0, read), size, version: `${size}:${modifiedAt}` };
      } finally {
        await handle.close().catch(() => {});
      }
    },
    save: (cwd, name, bytes): Promise<ConversationFile> => saveConversationFileAsync(cwd, name, bytes),
  };
}

export function phoneUsage(reader: Pick<AccountUsageReader, 'snapshot' | 'refresh'>, now = Date.now): NonNullable<ChatsOptions['usage']> {
  let checked = -Infinity;
  const accounts = (all: ReturnType<AccountUsageReader['snapshot']>) => all.map(({ agent, name, reported, limits, checkedAt, problem }) => ({
    agent, name, reported,
    windows: (limits?.windows ?? []).map(({ label, usedPercent, resetsAt, status }) => ({ label, usedPercent, resetsAt, status })),
    ...(limits?.reportedAt ?? checkedAt ? { at: Math.max(limits?.reportedAt ?? 0, checkedAt ?? 0) } : {}),
    ...(problem ? { problem } : {}),
  }));
  return {
    known: () => accounts(reader.snapshot()),
    check: async () => {
      const known = reader.snapshot();
      if (now() - checked < (known.some(({ problem }) => problem) ? TRY_AGAIN_MS : CHECK_AGAIN_MS)) return accounts(known);
      checked = now();
      return accounts(await reader.refresh());
    },
  };
}
