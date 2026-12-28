import { describe, expect, it } from 'vitest';
import type { DocumentCatalogItem } from './documentsCatalog.js';
import { readerAccess, readerByline, readerPreview } from './readerPreview.js';

const item: DocumentCatalogItem = {
  path: 'a.md', name: 'a.md', folder: '', kind: 'markdown', size: 5, modifiedAt: '2026-01-01T00:00:00Z',
  title: 'A', excerpt: '', author: 'Listed', evidence: false, editable: true,
};
const agents = { name: 'AGENTS.md', kind: 'markdown' as const, content: 'Shared rules', author: 'Ann' };
const claude = { name: 'CLAUDE.md', kind: 'markdown' as const, content: '@AGENTS.md\n\nOnly for Claude', author: 'Bo' };

describe('readerPreview', () => {
  it('describes a picture from the list until the server answers, and then from the answer alone', () => {
    const picture = { ...item, path: 'a.png', kind: 'image' as const };
    expect(readerPreview({ path: 'a.png', kind: 'image', item: picture, answer: { updatedAt: 0 } })).toMatchObject({ size: 5, author: 'Listed' });
    const answered = readerPreview({ path: 'a.png', kind: 'image', item: picture, answer: { updatedAt: 1, data: { name: 'a.png', kind: 'image', size: 7 } } });
    expect(answered).toMatchObject({ size: 7, modifiedAt: item.modifiedAt });
    expect(answered).not.toHaveProperty('author');
  });

  it('has nothing to draw before a text document is read', () => {
    expect(readerPreview({ path: 'a.md', kind: 'markdown', item, answer: { updatedAt: 0 } })).toBeNull();
  });

  it('names no writer of the AI instructions until both files are read, and then shows them as one', () => {
    const answer = { data: agents, updatedAt: 1 };
    const half = readerPreview({ path: 'AGENTS.md', kind: 'markdown', item: null, answer, claude: { updatedAt: 0 } });
    expect(half).toMatchObject({ content: 'Shared rules', author: undefined });
    const whole = readerPreview({ path: 'AGENTS.md', kind: 'markdown', item: null, answer, claude: { data: claude, updatedAt: 1 } });
    expect(whole?.content).toContain('Shared rules');
    expect(whole?.content).toContain('Only for Claude');
  });
});

describe('readerByline', () => {
  it('lets an answer that names nobody win over the list', () => {
    const preview = { name: 'a.md', kind: 'markdown' as const };
    expect(readerByline({ preview, answered: true, waiting: false, item }).author).toBeUndefined();
    expect(readerByline({ preview, answered: false, waiting: false, item }).author).toBe('Listed');
  });

  it('gives only the time while it waits', () => {
    expect(readerByline({ preview: agents, answered: true, waiting: true, item })).toEqual({ modifiedAt: item.modifiedAt });
  });
});

describe('readerAccess', () => {
  const open = { path: 'a.md', kind: 'markdown' as const, item, preview: null, readOnly: false };

  it('lets a workspace document be edited and moved, and a repository document only be read', () => {
    expect(readerAccess(open)).toEqual({ editable: true, movable: true });
    expect(readerAccess({ ...open, repo: 'app', item: null })).toEqual({ editable: false, movable: false });
    expect(readerAccess({ ...open, readOnly: true })).toEqual({ editable: false, movable: false });
  });

  it('moves a picture but does not edit it', () => {
    expect(readerAccess({ ...open, kind: 'image', item: { ...item, kind: 'image', editable: false } })).toEqual({ editable: false, movable: true });
  });

  it('treats video as a binary read-only movable artifact', () => {
    const videoItem = { ...item, path: 'demos/v2.mp4', kind: 'video' as const, editable: false };
    expect(readerPreview({ path: 'demos/v2.mp4', kind: 'video', item: videoItem, answer: { updatedAt: 0 } }))
      .toMatchObject({ name: 'demos/v2.mp4', kind: 'video', size: 5 });
    expect(readerAccess({ ...open, path: 'demos/v2.mp4', kind: 'video', item: videoItem })).toEqual({ editable: false, movable: true });
  });

  it('says why a file that ContextSpace looks after is read-only', () => {
    const readOnlyReason = 'Managed on the Board database — edit steps on the Board.';
    const plan = { ...item, path: 'PLAN.md', editable: false, readOnlyReason };
    expect(readerAccess({ ...open, path: 'PLAN.md', item: plan })).toEqual({ editable: false, movable: false, reason: 'Edit the plan on the Board' });
    expect(readerAccess({ ...open, path: 'PLAN.md', item: plan, readOnly: true })).not.toHaveProperty('reason');
  });

  it('holds AGENTS.md read-only before the list is there', () => {
    expect(readerAccess({ ...open, path: 'AGENTS.md', item: null })).toEqual({ editable: false, movable: false });
  });
});
