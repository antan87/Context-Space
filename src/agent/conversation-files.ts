/**
 * Files people attach to a chat message, and pictures agents send back. A file is saved once in the workspace's
 * `.contextspace/chat-files/<id>/<name>`, and messages only point to it: the conversation record and the live stream
 * resend every message, so they never carry the bytes.
 *
 * The id is the hash of the bytes. Pasting the same picture twice, or reopening a conversation that replays it, finds
 * the file that is already there.
 */
import { createHash, randomUUID } from 'node:crypto';
import { closeSync, constants, lstatSync, mkdirSync, openSync, readSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { assertFileHandleMatchesPath, readFileHandleAtMost } from '../resources/fs-safety.js';
import { MAX_CHAT_FILE_BYTES, type ConversationFile } from './conversation-types.js';

/** The agents' APIs refuse pictures over about 5 MB once encoded. A larger one goes as a path only, and the agent opens it itself. */
const MAX_PROMPT_PICTURE_BYTES = 3_750_000;
const MAX_PROMPT_PICTURES_TOTAL_BYTES = 15_000_000;
const FOLDER = ['.contextspace', 'chat-files'] as const;
const FILE_ID = /^[a-f0-9]{32}$/;

type PictureType = NonNullable<ConversationFile['picture']>;
const PICTURE_EXTENSIONS: Record<PictureType, string> = {
  'image/png': '.png', 'image/jpeg': '.jpg', 'image/gif': '.gif', 'image/webp': '.webp',
};

export class ConversationFileError extends Error {}

/** A picture's type from its first bytes: a name or a sent type may be wrong, and only these four are ever shown as a picture. */
export function pictureType(head: Uint8Array): PictureType | undefined {
  const text = Buffer.from(head.buffer, head.byteOffset, Math.min(head.byteLength, 12)).toString('latin1');
  if (text.startsWith('\x89PNG\r\n\x1a\n')) return 'image/png';
  if (text.startsWith('\xff\xd8\xff')) return 'image/jpeg';
  if (text.startsWith('GIF87a') || text.startsWith('GIF89a')) return 'image/gif';
  if (text.startsWith('RIFF') && text.slice(8, 12) === 'WEBP') return 'image/webp';
  return undefined;
}

/** A name that is safe on every system, keeps its extension, and stays on one line of the note the agent reads. */
export function safeFileName(name: string): string {
  const base = (name.normalize('NFC').split(/[\\/]/).pop() ?? '')
    .replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, '')
    .replace(/[<>:"|?*]/g, '_')
    .replace(/^[.\s]+|[.\s]+$/g, '');
  const extension = path.extname(base).slice(0, 20);
  const stem = Array.from(base.slice(0, base.length - path.extname(base).length)).slice(0, 80).join('').trim() || 'file';
  return `${/^(?:con|prn|aux|nul|com\d|lpt\d)$/i.test(stem.split('.')[0]!) ? '_' : ''}${stem}${extension}`;
}

/** The path inside the workspace, with `/`. */
export function conversationFilePath(file: Pick<ConversationFile, 'id' | 'name'>): string {
  return [...FOLDER, file.id, file.name].join('/');
}

function statOrNull(target: string) {
  try {
    return lstatSync(target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

/** The file's folder, created on request. A link anywhere on the way is refused, so nothing is read or written elsewhere. */
function fileFolder(root: string, id: string, create: boolean): string | null {
  let current = root;
  for (const segment of [...FOLDER, id]) {
    current = path.join(current, segment);
    let stat = statOrNull(current);
    if (!stat) {
      if (!create) return null;
      mkdirSync(current, { recursive: true, mode: 0o700 });
      stat = lstatSync(current);
    }
    if (!stat.isDirectory()) throw new ConversationFileError('The folder for chat files is not a normal folder.');
  }
  return current;
}

function findFile(root: string, id: string, name: string): { path: string; file: ConversationFile } | null {
  if (!FILE_ID.test(id) || safeFileName(name) !== name) return null;
  const folder = fileFolder(root, id, false);
  if (!folder) return null;
  const target = path.join(folder, name);
  const stat = statOrNull(target);
  if (!stat?.isFile()) return null;
  const head = Buffer.alloc(12);
  const opened = openSync(target, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    readSync(opened, head, 0, head.length, 0);
  } finally {
    closeSync(opened);
  }
  const picture = pictureType(head);
  return { path: target, file: { id, name, size: stat.size, ...(picture ? { picture } : {}) } };
}

/** Saves a file, or finds the same one saved before. Synchronous, so an agent's picture keeps its place among its words. */
export function saveConversationFile(root: string, name: string, bytes: Uint8Array): ConversationFile {
  if (!bytes.byteLength) throw new ConversationFileError('This file is empty.');
  if (bytes.byteLength > MAX_CHAT_FILE_BYTES) {
    throw new ConversationFileError(`Files can be up to ${MAX_CHAT_FILE_BYTES / 1024 / 1024} MB.`);
  }
  const id = createHash('sha256').update(bytes).digest('hex').slice(0, 32);
  const picture = pictureType(bytes);
  const file: ConversationFile = { id, name: safeFileName(name), size: bytes.byteLength, ...(picture ? { picture } : {}) };
  if (findFile(root, id, file.name)?.file.size === file.size) return file;

  const folder = fileFolder(root, id, true)!;
  // The folder ignores itself, so an older workspace's .gitignore (or a repository that is the workspace) never commits it.
  const ignore = path.join(path.dirname(folder), '.gitignore');
  if (!statOrNull(ignore)) writeFileSync(ignore, '*\n', { mode: 0o600 });
  const temporary = path.join(folder, `.${randomUUID()}.tmp`);
  try {
    writeFileSync(temporary, bytes, { mode: 0o600, flag: 'wx' });
    renameSync(temporary, path.join(folder, file.name));
  } finally {
    rmSync(temporary, { force: true });
  }
  return file;
}

/** Saves a picture an agent sent. One the person attached earlier keeps its own name when a reopened conversation replays it. */
export function saveAgentPicture(root: string, data: string): ConversationFile {
  if (data.length > Math.ceil(MAX_CHAT_FILE_BYTES / 3) * 4) throw new ConversationFileError('The picture is too large.');
  const bytes = Buffer.from(data, 'base64');
  const type = pictureType(bytes);
  if (!type) throw new ConversationFileError('The picture is of a kind the chat cannot show.');
  const id = createHash('sha256').update(bytes).digest('hex').slice(0, 32);
  const folder = fileFolder(root, id, false);
  const known = folder && readdirSync(folder).find((name) => findFile(root, id, name)?.file.size === bytes.byteLength);
  return saveConversationFile(root, known || `picture-${id.slice(0, 6)}${PICTURE_EXTENSIONS[type]}`, bytes);
}

/** Opens a saved file for reading, or null when it is not there. The caller closes the handle. */
export async function openConversationFile(root: string, id: string, name: string): Promise<{ handle: fs.FileHandle; file: ConversationFile } | null> {
  const found = findFile(root, id, name);
  if (!found) return null;
  const handle = await fs.open(found.path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    await assertFileHandleMatchesPath(handle, found.path);
    return { handle, file: found.file };
  } catch (error) {
    await handle.close().catch(() => {});
    throw error;
  }
}

/** The saved files a message names, with their real size and type. Throws when one is gone. */
export function resolveConversationFiles(root: string, wanted: readonly { id: string; name: string }[]): ConversationFile[] {
  return wanted.map(({ id, name }) => {
    const found = findFile(root, id, name);
    if (!found) throw new ConversationFileError(`${safeFileName(name)} is no longer saved. Remove it and attach it again.`);
    return found.file;
  });
}

/** The pictures a prompt carries itself. One that is too large is left out: the agent still gets its path. */
export async function readPromptPictures(root: string, files: readonly ConversationFile[]): Promise<{ data: string; mimeType: string }[]> {
  const pictures: { data: string; mimeType: string }[] = [];
  let total = 0;
  for (const { id, name, size, picture } of files) {
    if (!picture || size > MAX_PROMPT_PICTURE_BYTES || total + size > MAX_PROMPT_PICTURES_TOTAL_BYTES) continue;
    const opened = await openConversationFile(root, id, name);
    if (!opened) throw new ConversationFileError(`${name} is no longer saved. Attach it again.`);
    try {
      const bytes = await readFileHandleAtMost(opened.handle, MAX_PROMPT_PICTURE_BYTES);
      total += bytes.length;
      pictures.push({ data: bytes.toString('base64'), mimeType: picture });
    } finally {
      await opened.handle.close().catch(() => {});
    }
  }
  return pictures;
}

export const FILES_START = '<contextspace-files source="contextspace-app">';
export const FILES_END = '</contextspace-files>';

/** Tells the agent where the files are. Sent after the person's words, and cut out again when the conversation is replayed. */
export function conversationFilesNote(root: string, files: readonly ConversationFile[]): string {
  return [
    FILES_START,
    'Added by ContextSpace: the person attached these files to this message. Read them from here:',
    ...files.map((file) => `- ${path.join(root, ...conversationFilePath(file).split('/'))}`),
    FILES_END,
  ].join('\n');
}

/** The files a replayed message named in its note, as far as they are still saved. */
export function filesFromNote(root: string, text: string): ConversationFile[] {
  const start = text.indexOf(FILES_START);
  const end = start < 0 ? -1 : text.indexOf(FILES_END, start);
  if (end < 0) return [];
  const files: ConversationFile[] = [];
  for (const line of text.slice(start, end).split('\n')) {
    const match = /^- .*[\\/]chat-files[\\/]([a-f0-9]{32})[\\/]([^\\/]+)$/.exec(line.trimEnd());
    try {
      const found = match && findFile(root, match[1]!, match[2]!);
      if (found) files.push(found.file);
    } catch {
      // A folder that was replaced by a link: the message still comes back, without its files.
    }
  }
  return files;
}

export function isConversationFileList(value: unknown): value is ConversationFile[] {
  return Array.isArray(value) && value.every((item: Partial<ConversationFile> | null) =>
    typeof item?.id === 'string' && FILE_ID.test(item.id) && typeof item.name === 'string' && safeFileName(item.name) === item.name
    && typeof item.size === 'number');
}
