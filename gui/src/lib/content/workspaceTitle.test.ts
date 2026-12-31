import { describe, expect, it } from 'vitest';
import { workspaceTitle } from './workspaceTitle.js';

describe('workspaceTitle', () => {
  it('is the title the developer gave it, then its name', () => {
    expect(workspaceTitle({ name: 'Redo GUI', branchName: 'redo-gui' }, ' Palette work ')).toBe('Palette work');
    expect(workspaceTitle({ name: 'Redo GUI', branchName: 'redo-gui' })).toBe('Redo GUI');
    expect(workspaceTitle({ name: 'Redo GUI', branchName: 'redo-gui' }, '  ')).toBe('Redo GUI');
  });

  it('is the id exactly as the left bar shows it when the workspace has no name', () => {
    expect(workspaceTitle({ name: '', branchName: '1-front-door-fixes' })).toBe('1-front-door-fixes');
    expect(workspaceTitle({ name: '  ', branchName: 'feat/simplify-the-logic' })).toBe('feat/simplify-the-logic');
  });
});
