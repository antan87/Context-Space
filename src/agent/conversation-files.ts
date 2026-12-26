/**
 * Files people attach to a chat message, and pictures agents send back. A file is saved once in the workspace's
 * `.contextspace/chat-files/<id>/<name>`, and messages only point to it: the conversation record and the live stream
 * resend every message, so they never carry the bytes.
 *
 * The id is the hash of the bytes. Pasting the same picture twice, or reopening a conversation that replays it, finds
 * the file that is already there.
 */
import { createHash, randomUUID } from 'node:crypto';
import { closeSync, constants, lstatSync, mkdirSync, openSync, readFileSync, readSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { readFileHandleAtMost } from '../utils/fs-safety.js';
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
  const extension = Array.from(path.extname(base)).slice(0, 20).join('');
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

const fileId = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex').slice(0, 32);

function isUnchanged(target: string, id: string): boolean {
  const opened = openSync(target, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    return fileId(readFileSync(opened)) === id;
  } finally {
    closeSync(opened);
  }
}

/** Saves a file, or finds the same one saved before. Synchronous, so an agent's picture keeps its place among its words. */
export function saveConversationFile(root: string, name: string, bytes: Uint8Array): ConversationFile {
  if (!bytes.byteLength) throw new ConversationFileError('This file is empty.');
  if (bytes.byteLength > MAX_CHAT_FILE_BYTES) {
    throw new ConversationFileError(`Files can be up to ${MAX_CHAT_FILE_BYTES / 1024 / 1024} MB.`);
  }
  const id = fileId(bytes);
  const picture = pictureType(bytes);
  const file: ConversationFile = { id, name: safeFileName(name), size: bytes.byteLength, ...(picture ? { picture } : {}) };
  const saved = findFile(root, id, file.name);
  if (saved?.file.size === file.size && isUnchanged(saved.path, id)) return file;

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
  const id = fileId(bytes);
  const folder = fileFolder(root, id, false);
  const known = folder && readdirSync(folder).find((name) => findFile(root, id, name)?.file.size === bytes.byteLength);
  return saveConversationFile(root, known || `picture-${id.slice(0, 6)}${PICTURE_EXTENSIONS[type]}`, bytes);
}

async function statOrNullAsync(target: string) {
  try {
    return await fs.lstat(target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

/** The file's folder, created on request (async). A link anywhere on the way is refused. */
async function fileFolderAsync(root: string, id: string, create: boolean): Promise<string | null> {
  let current = root;
  for (const segment of [...FOLDER, id]) {
    current = path.join(current, segment);
    let stat = await statOrNullAsync(current);
    if (!stat) {
      if (!create) return null;
      await fs.mkdir(current, { recursive: true, mode: 0o700 });
      stat = await fs.lstat(current);
    }
    if (!stat.isDirectory()) throw new ConversationFileError('The folder for chat files is not a normal folder.');
  }
  return current;
}

async function findFileAsync(root: string, id: string, name: string): Promise<{ path: string; file: ConversationFile } | null> {
  if (!FILE_ID.test(id) || safeFileName(name) !== name) return null;
  const folder = await fileFolderAsync(root, id, false);
  if (!folder) return null;
  const target = path.join(folder, name);
  const stat = await statOrNullAsync(target);
  if (!stat?.isFile()) return null;
  const head = Buffer.alloc(12);
  const handle = await fs.open(target, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    await handle.read(head, 0, head.length, 0);
  } finally {
    await handle.close().catch(() => {});
  }
  const picture = pictureType(head);
  return { path: target, file: { id, name, size: stat.size, ...(picture ? { picture } : {}) } };
}

async function isUnchangedAsync(target: string, id: string): Promise<boolean> {
  const handle = await fs.open(target, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size < 1 || stat.size > MAX_CHAT_FILE_BYTES) return false;
    return fileId(await readFileHandleAtMost(handle, stat.size)) === id;
  } finally {
    await handle.close().catch(() => {});
  }
}

/** Saves a file asynchronously, or finds the same one saved before. */
export async function saveConversationFileAsync(root: string, name: string, bytes: Uint8Array): Promise<ConversationFile> {
  if (!bytes.byteLength) throw new ConversationFileError('This file is empty.');
  if (bytes.byteLength > MAX_CHAT_FILE_BYTES) {
    throw new ConversationFileError(`Files can be up to ${MAX_CHAT_FILE_BYTES / 1024 / 1024} MB.`);
  }
  const id = fileId(bytes);
  const picture = pictureType(bytes);
  const file: ConversationFile = { id, name: safeFileName(name), size: bytes.byteLength, ...(picture ? { picture } : {}) };
  const saved = await findFileAsync(root, id, file.name);
  if (saved?.file.size === file.size && await isUnchangedAsync(saved.path, id)) return file;

  const folder = (await fileFolderAsync(root, id, true))!;
  // The folder ignores itself, so an older workspace's .gitignore (or a repository that is the workspace) never commits it.
  const ignore = path.join(path.dirname(folder), '.gitignore');
  await fs.writeFile(ignore, '*\n', { mode: 0o600, flag: 'wx' }).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  });
  const temporary = path.join(folder, `.${randomUUID()}.tmp`);
  try {
    await fs.writeFile(temporary, bytes, { mode: 0o600, flag: 'wx' });
    await fs.rename(temporary, path.join(folder, file.name));
  } finally {
    await fs.rm(temporary, { force: true }).catch(() => {});
  }
  return file;
}

/**
 * Reads a saved file, or null when it is not there any more. The bytes must still give the file's id: that refuses a file
 * something in the workspace replaced later, and one reached through a folder swapped for a link after it was looked up.
 */
export async function readConversationFile(root: string, id: string, name: string): Promise<{ bytes: Buffer; file: ConversationFile } | null> {
  const found = await findFileAsync(root, id, name);
  if (!found?.file.size || found.file.size > MAX_CHAT_FILE_BYTES) return null;
  const handle = await fs.open(found.path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const bytes = await readFileHandleAtMost(handle, found.file.size);
    return fileId(bytes) === id ? { bytes, file: found.file } : null;
  } finally {
    await handle.close().catch(() => {});
  }
}

/** The saved files a message names, with their real size and type. Throws when one is gone or is not what was attached. */
export function resolveConversationFiles(root: string, wanted: readonly { id: string; name: string }[]): ConversationFile[] {
  return wanted.map(({ id, name }) => {
    const found = findFile(root, id, name);
    if (!found) throw new ConversationFileError(`${safeFileName(name)} is no longer saved. Remove it and attach it again.`);
    if (found.file.size > MAX_CHAT_FILE_BYTES || !isUnchanged(found.path, id)) {
      throw new ConversationFileError(`${name} was changed after it was attached. Remove it and attach it again.`);
    }
    return found.file;
  });
}

/** The pictures a prompt carries itself. One that is too large is left out: the agent still gets its path. */
export async function readPromptPictures(root: string, files: readonly ConversationFile[]): Promise<{ data: string; mimeType: string }[]> {
  const pictures: { data: string; mimeType: string }[] = [];
  let total = 0;
  for (const { id, name, size, picture } of files) {
    if (!picture || size > MAX_PROMPT_PICTURE_BYTES || total + size > MAX_PROMPT_PICTURES_TOTAL_BYTES) continue;
    const read = await readConversationFile(root, id, name);
    if (!read) throw new ConversationFileError(`${name} is no longer saved, or was changed. Attach it again.`);
    total += read.bytes.length;
    pictures.push({ data: read.bytes.toString('base64'), mimeType: picture });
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
  const files: ConversationFile[] = [];
  // Two turns can come back as one message with a note each. One still arriving has no end yet, and is read when it has.
  const notes = text.split(FILES_START).slice(1).filter((part) => part.includes(FILES_END)).map((part) => part.slice(0, part.indexOf(FILES_END)));
  for (const line of notes.join('\n').split('\n')) {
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
