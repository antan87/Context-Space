import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { conversationDraftsReply } from './conversation-drafts.js';

const folders: string[] = [];
const scratch = () => {
  const folder = mkdtempSync(path.join(tmpdir(), 'cs-drafts-'));
  folders.push(folder);
  return path.join(folder, 'conversation-drafts');
};
afterEach(() => { for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true }); });

describe('desktop conversation drafts', () => {
  it('gives back after a restart what was written before it', () => {
    const directory = scratch();
    expect(conversationDraftsReply(directory, '/ws/a', undefined)).toBeNull();
    expect(conversationDraftsReply(directory, '/ws/a', '{"unassigned":{"text":"keep me"}}')).toBe(true);
    expect(conversationDraftsReply(directory, '/ws/a', undefined)).toBe('{"unassigned":{"text":"keep me"}}');
    expect(conversationDraftsReply(directory, '/ws/b', undefined)).toBeNull();
  });

  it('refuses a workspace that is not a short string, and reports failures other than a missing file', () => {
    const directory = scratch();
    const reported: string[] = [];
    expect(conversationDraftsReply(directory, 42, 'x')).toBeNull();
    expect(conversationDraftsReply(directory, 'x'.repeat(8193), 'x')).toBeNull();
    expect(conversationDraftsReply(path.join(directory, '\0'), '/ws/a', 'x', (code: string) => reported.push(code))).toBeNull();
    expect(reported.length).toBe(1);
  });

  // Electron sends a synchronous IPC reply on the first assignment to event.returnValue and drops later ones,
  // so an early `returnValue = null` meant the saved drafts never reached the page.
  it('is answered with a single assignment in the main process', () => {
    const main = readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
    const handler = main.slice(main.indexOf("ipcMain.on('conversation:drafts'"), main.indexOf('function registerUpdateIpc'));
    expect(handler).toContain('conversationDraftsReply(');
    expect(handler.match(/event\.returnValue\s*=/g)).toHaveLength(1);
  });
});
