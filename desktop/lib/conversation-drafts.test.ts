import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { conversationDraftsReply, draftsReply } from './conversation-drafts.js';

const folders: string[] = [];
const scratch = () => {
  const folder = mkdtempSync(path.join(tmpdir(), 'cs-drafts-'));
  folders.push(folder);
  return path.join(folder, 'conversation-drafts');
};
const fileFor = (directory: string, workspace: string) =>
  path.join(directory, createHash('sha256').update(workspace).digest('hex') + '.json');
afterEach(() => { for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true }); });

describe('desktop conversation drafts', () => {
  it('gives back after a restart what was written before it', () => {
    const directory = scratch();
    expect(conversationDraftsReply(directory, '/ws/a', undefined)).toBeNull();
    expect(conversationDraftsReply(directory, '/ws/a', { unassigned: { text: 'keep me' } })).toBe(true);
    expect(conversationDraftsReply(directory, '/ws/a', undefined)).toBe('{"unassigned":{"text":"keep me"}}');
    expect(conversationDraftsReply(directory, '/ws/b', undefined)).toBeNull();
  });

  it('refuses a workspace that is not a short string, and reports failures other than a missing file', () => {
    const directory = scratch();
    const reported: string[] = [];
    expect(conversationDraftsReply(directory, 42, {})).toBeNull();
    expect(conversationDraftsReply(directory, 'x'.repeat(8193), {})).toBeNull();
    expect(conversationDraftsReply(path.join(directory, '\0'), '/ws/a', {}, (code: string) => reported.push(code))).toBe(false);
    expect(reported.length).toBe(1);
  });

  it('is answered with a single assignment in the main process', () => {
    const main = readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
    const handler = main.slice(main.indexOf("ipcMain.on('workspace:drafts'"), main.indexOf('function registerUpdateIpc'));
    expect(handler).toContain('draftsReply(');
    expect(handler.match(/event\.returnValue\s*=/g)).toHaveLength(1);
  });
});

it('shares the desktop port across kinds and reads chat drafts from existing profiles', () => {
  const directory = scratch();
  const userData = path.dirname(directory);
  mkdirSync(directory);
  writeFileSync(fileFor(directory, '/ws/a'), '{"chat":{"text":"old chat"}}');
  expect(draftsReply(userData, 'line-note', '/ws/a', { note: { text: 'unsent line note' } })).toBe(true);
  expect(draftsReply(userData, 'conversation', '/ws/a', undefined)).toBe('{"chat":{"text":"old chat"}}');
  expect(draftsReply(userData, 'line-note', '/ws/a', undefined)).toBe('{"note":{"text":"unsent line note"}}');
  expect(draftsReply(userData, 'line-note', '/ws/b', undefined)).toBeNull();
  expect(draftsReply(userData, '../elsewhere', '/ws/a', {})).toBeNull();
});

it('keeps edits and discard markers through a restart with the draft file still unreadable', () => {
  const directory = scratch();
  const ws = '/ws/a';
  const file = fileFor(directory, ws);
  expect(conversationDraftsReply(directory, ws, { old: { text: 'discard me' }, keep: { text: 'keep me' } })).toBe(true);
  renameSync(file, file + '.backup');
  mkdirSync(file);
  expect(conversationDraftsReply(directory, ws, undefined)).toBe(false);
  expect(conversationDraftsReply(directory, ws, { old: null, new: { text: 'new draft' } })).toBe(false);
  expect(conversationDraftsReply(directory, ws, undefined)).toEqual({ unsaved: '{"new":{"text":"new draft"}}' });
  rmSync(file, { recursive: true });
  renameSync(file + '.backup', file);
  expect(conversationDraftsReply(directory, ws, undefined)).toBe('{"keep":{"text":"keep me"},"new":{"text":"new draft"}}');
  expect(readdirSync(directory)).toEqual([path.basename(file)]);
  expect(conversationDraftsReply(directory, ws, { keep: null, new: null })).toBe(true);
  expect(readdirSync(directory)).toEqual([]);
});

it.each(['conversation', 'line-note'])('drops stored %s drafts for exactly the selected workspace', (kind) => {
  const userData = path.dirname(scratch());
  const first = '["/ws/a","first incarnation"]';
  const second = '["/ws/a","second incarnation"]';
  expect(draftsReply(userData, kind, first, { a: { text: 'remove' } })).toBe(true);
  expect(draftsReply(userData, kind, second, { b: { text: 'keep' } })).toBe(true);
  expect(draftsReply(userData, kind, first, null)).toBe(true);
  expect(draftsReply(userData, kind, first, undefined)).toBeNull();
  expect(draftsReply(userData, kind, second, undefined)).toBe('{"b":{"text":"keep"}}');
});

it.each(['conversation', 'line-note'])('recovers both %s texts after restarting with an unreadable draft file', (kind) => {
  const userData = path.dirname(scratch());
  const directory = path.join(userData, kind + '-drafts');
  const ws = '/ws/a';
  const file = fileFor(directory, ws);
  expect(draftsReply(userData, kind, ws, { same: { text: 'Original' } })).toBe(true);
  renameSync(file, file + '.backup');
  mkdirSync(file);
  expect(draftsReply(userData, kind, ws, undefined)).toBe(false);
  const recoveryKey = 'draft-recovery:original';
  expect(draftsReply(userData, kind, ws, { same: { text: 'New text' } }, undefined, { same: recoveryKey })).toBe(false);
  expect(draftsReply(userData, kind, ws, undefined)).toEqual({ unsaved: '{"same":{"text":"New text"}}' });
  rmSync(file, { recursive: true });
  renameSync(file + '.backup', file);
  const recovered = { same: { text: 'New text' }, [recoveryKey]: { text: 'Original' } };
  expect(JSON.parse(draftsReply(userData, kind, ws, undefined) as string)).toEqual(recovered);
  expect(JSON.parse(draftsReply(userData, kind, ws, undefined) as string)).toEqual(recovered);
});
