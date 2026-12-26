import { mkdir, mkdtemp, readFile, rename, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  conversationFilePath, conversationFilesNote, filesFromNote, isConversationFileList, pictureType, readConversationFile,
  readPromptPictures, resolveConversationFiles, safeFileName, saveAgentPicture, saveConversationFile,
  saveConversationFileAsync,
} from './conversation-files.js';
import { stripContextSpaceEnvelopes } from './conversation-room-relay.js';
import { MAX_CHAT_FILE_BYTES } from './conversation-types.js';

const png = (size = 40) => {
  const bytes = Buffer.alloc(size, 7);
  Buffer.from('\x89PNG\r\n\x1a\n', 'latin1').copy(bytes);
  return bytes;
};
let root: string;
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'chat-files-')); });
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

describe('chat files', () => {
  it('saves a file once, readable by its owner only, in a folder Git ignores', async () => {
    const file = saveConversationFile(root, 'Screen shot.png', png());
    expect(file).toEqual({ id: expect.stringMatching(/^[a-f0-9]{32}$/), name: 'Screen shot.png', size: 40, picture: 'image/png' });
    expect(saveConversationFile(root, 'Screen shot.png', png())).toEqual(file);
    const saved = join(root, conversationFilePath(file));
    expect(await readFile(saved)).toEqual(png());
    if (process.platform !== 'win32') expect((await stat(saved)).mode & 0o777).toBe(0o600);
    expect(await readFile(join(root, '.contextspace/chat-files/.gitignore'), 'utf8')).toBe('*\n');
  });

  it('trusts the bytes, not the name, about what is a picture', () => {
    expect(saveConversationFile(root, 'page.png', Buffer.from('<script>alert(1)</script>')).picture).toBeUndefined();
    expect(saveConversationFile(root, 'drawing.svg', Buffer.from('<svg onload="x()"/>')).picture).toBeUndefined();
    expect(pictureType(Buffer.from('\xff\xd8\xff\xe0', 'latin1'))).toBe('image/jpeg');
    expect(pictureType(Buffer.from('GIF89a'))).toBe('image/gif');
    expect(pictureType(Buffer.from('RIFF0000WEBP'))).toBe('image/webp');
    expect(pictureType(Buffer.from('RIFF0000WAVE'))).toBeUndefined();
  });

  it.each([
    ['../../etc/passwd', 'passwd'], ['C:\\Users\\me\\a.txt', 'a.txt'], ['.env', 'env'], ['..', 'file'], ['', 'file'],
    ['a\nb\u202e.txt', 'ab.txt'], ['what?<b>.md', 'what__b_.md'], ['CON.txt', '_CON.txt'], [`${'x'.repeat(200)}.png`, `${'x'.repeat(80)}.png`],
  ])('makes a safe name of %j', (name, safe) => {
    expect(safeFileName(name)).toBe(safe);
    expect(safeFileName(safe)).toBe(safe);
  });

  it('never cuts an emoji in half, so the name can be part of an address', () => {
    for (const name of [`a.${'😀'.repeat(30)}`, `${'😀'.repeat(90)}.png`]) expect(() => encodeURIComponent(safeFileName(name))).not.toThrow();
  });

  it('refuses an empty file and one over the limit', () => {
    expect(() => saveConversationFile(root, 'a.txt', new Uint8Array())).toThrow('empty');
    expect(() => saveConversationFile(root, 'a.bin', new Uint8Array(MAX_CHAT_FILE_BYTES + 1))).toThrow('25 MB');
  });

  it('opens only files it saved, never a path or a link that leads elsewhere', async () => {
    const file = saveConversationFile(root, 'a.txt', Buffer.from('hello'));
    await writeFile(join(root, 'secret.txt'), 'secret');
    for (const [id, name] of [[file.id, '../a.txt'], ['..', 'secret.txt'], [file.id, 'b.txt'], ['0'.repeat(32), 'a.txt']]) {
      expect(await readConversationFile(root, id!, name!)).toBeNull();
      expect(() => resolveConversationFiles(root, [{ id: id!, name: name! }])).toThrow('no longer saved');
    }
    if (process.platform === 'win32') return;
    await symlink(join(root, 'secret.txt'), join(root, '.contextspace/chat-files', file.id, 'link.txt'));
    expect(await readConversationFile(root, file.id, 'link.txt')).toBeNull();
    const other = await mkdtemp(join(tmpdir(), 'chat-files-other-'));
    try {
      await mkdir(join(other, 'ws', '.contextspace'), { recursive: true });
      await symlink(root, join(other, 'ws', '.contextspace', 'chat-files'));
      expect(() => saveConversationFile(join(other, 'ws'), 'a.txt', Buffer.from('x'))).toThrow('not a normal folder');
    } finally {
      await rm(other, { recursive: true, force: true });
    }
  });

  it('never gives out other bytes than the ones it saved, and saves them again when asked', async () => {
    const file = saveConversationFile(root, 'shot.png', png());
    expect((await readConversationFile(root, file.id, file.name))?.bytes).toEqual(png());
    const other = png();
    other[39] = 8;
    await writeFile(join(root, conversationFilePath(file)), other);
    expect(await readConversationFile(root, file.id, file.name)).toBeNull();
    await expect(readPromptPictures(root, [file])).rejects.toThrow('was changed');
    expect(() => resolveConversationFiles(root, [file])).toThrow('shot.png was changed after it was attached');
    expect(saveConversationFile(root, 'shot.png', png())).toEqual(file);
    expect((await readConversationFile(root, file.id, file.name))?.bytes).toEqual(png());
  });

  it('gives the agent small pictures itself and leaves a large one to its path', async () => {
    const small = saveConversationFile(root, 'small.png', png());
    const large = saveConversationFile(root, 'large.png', png(4_000_000));
    const text = saveConversationFile(root, 'notes.txt', Buffer.from('notes'));
    expect(await readPromptPictures(root, [small, large, text])).toEqual([{ data: png().toString('base64'), mimeType: 'image/png' }]);
    await rm(join(root, conversationFilePath(small)));
    await expect(readPromptPictures(root, [small])).rejects.toThrow('small.png is no longer saved');
  });

  it('names the files in a note that a replay cuts out and reads back', () => {
    const files = [saveConversationFile(root, 'shot.png', png()), saveConversationFile(root, 'a b.txt', Buffer.from('text'))];
    const sent = `Look at this\n\n${conversationFilesNote(root, files)}`;
    expect(sent).toContain(join(root, conversationFilePath(files[0]!)));
    expect(stripContextSpaceEnvelopes(sent)).toBe('Look at this');
    expect(filesFromNote(root, sent)).toEqual(files);
    expect(filesFromNote(root, sent.replaceAll(files[1]!.id, '0'.repeat(32)))).toEqual([files[0]]);
    expect(filesFromNote(root, 'No files here')).toEqual([]);
    const two = `One\n${conversationFilesNote(root, [files[0]!])}Two\n${conversationFilesNote(root, [files[1]!])}`;
    expect(filesFromNote(root, two)).toEqual(files);
    expect(filesFromNote(root, two.slice(0, -5))).toEqual([files[0]]);
  });

  it.skipIf(process.platform === 'win32')('reads a note back without its files when their folder became a link', async () => {
    const note = conversationFilesNote(root, [saveConversationFile(root, 'shot.png', png())]);
    await rename(join(root, '.contextspace/chat-files'), join(root, 'elsewhere'));
    await symlink(join(root, 'elsewhere'), join(root, '.contextspace/chat-files'));
    expect(filesFromNote(root, note)).toEqual([]);
  });

  it('keeps the name of a picture the person attached when the agent sends the same one back', () => {
    const mine = saveConversationFile(root, 'login page.png', png());
    expect(saveAgentPicture(root, png().toString('base64'))).toEqual(mine);
    expect(saveAgentPicture(root, png(50).toString('base64')).name).toMatch(/^picture-[a-f0-9]{6}\.png$/);
    expect(() => saveAgentPicture(root, Buffer.from('<svg/>').toString('base64'))).toThrow('cannot show');
  });

  it('accepts only well-formed files from a saved conversation', () => {
    const file = saveConversationFile(root, 'a.txt', Buffer.from('hello'));
    expect(isConversationFileList([file])).toBe(true);
    for (const bad of [null, {}, [null], [{ ...file, id: '../x' }], [{ ...file, name: '../a' }], [{ ...file, size: '1' }]]) {
      expect(isConversationFileList(bad)).toBe(false);
    }
  });

  it('saves files asynchronously with dedupe, mode 0o600, .gitignore, validation, and tamper rewrite', async () => {
    const file = await saveConversationFileAsync(root, 'Async shot.png', png());
    expect(file).toEqual({ id: expect.stringMatching(/^[a-f0-9]{32}$/), name: 'Async shot.png', size: 40, picture: 'image/png' });
    expect(await saveConversationFileAsync(root, 'Async shot.png', png())).toEqual(file);
    const saved = join(root, conversationFilePath(file));
    expect((await readConversationFile(root, file.id, file.name))?.bytes).toEqual(png());
    if (process.platform !== 'win32') expect((await stat(saved)).mode & 0o777).toBe(0o600);
    expect(await readFile(join(root, '.contextspace/chat-files/.gitignore'), 'utf8')).toBe('*\n');

    await expect(saveConversationFileAsync(root, 'empty.txt', new Uint8Array())).rejects.toThrow('empty');
    await expect(saveConversationFileAsync(root, 'huge.bin', new Uint8Array(MAX_CHAT_FILE_BYTES + 1))).rejects.toThrow('25 MB');

    const tampered = png();
    tampered[39] = 9;
    await writeFile(saved, tampered);
    expect(await readConversationFile(root, file.id, file.name)).toBeNull();
    expect(await saveConversationFileAsync(root, 'Async shot.png', png())).toEqual(file);
    expect((await readConversationFile(root, file.id, file.name))?.bytes).toEqual(png());

    if (process.platform === 'win32') return;
    const other = await mkdtemp(join(tmpdir(), 'chat-files-async-other-'));
    try {
      await mkdir(join(other, 'ws', '.contextspace'), { recursive: true });
      await symlink(root, join(other, 'ws', '.contextspace', 'chat-files'));
      await expect(saveConversationFileAsync(join(other, 'ws'), 'a.txt', Buffer.from('x'))).rejects.toThrow('not a normal folder');
    } finally {
      await rm(other, { recursive: true, force: true });
    }
  });
});
