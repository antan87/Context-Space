import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { groupFolderNote } from './workspace-folders.js';

const dir = path.join(path.sep, 'home', 'me', 'workspaces');

describe('groupFolderNote', () => {
  it('says nothing when every workspace sits directly in the workspaces folder', () => {
    expect(groupFolderNote(dir, [path.join(dir, 'invoice'), path.join(dir, 'tide-alerts')])).toBeUndefined();
    expect(groupFolderNote(dir, [])).toBeUndefined();
  });

  it('names the group folder a branch name with "/" creates', () => {
    expect(groupFolderNote(dir, [path.join(dir, 'feat', 'invoice-currency')]))
      .toBe('feat/ is a folder for branch names with "/", not a workspace.');
  });

  it('names each group once, sorted', () => {
    expect(groupFolderNote(dir, [
      path.join(dir, 'fix', 'a'), path.join(dir, 'feat', 'b'), path.join(dir, 'feat', 'c'), path.join(dir, 'plain'),
    ])).toBe('feat/, fix/ are folders for branch names with "/", not workspaces.');
  });

  it('ignores workspaces outside the workspaces folder', () => {
    expect(groupFolderNote(dir, [path.join(path.sep, 'elsewhere', 'feat', 'x')])).toBeUndefined();
  });
});
