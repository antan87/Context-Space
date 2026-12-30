import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setTimeFormat } from '../../lib/time.js';
import {
  artifactActorName,
  artifactAuthorLabel,
  artifactAuthorSearchText,
  artifactEditedLabel,
  artifactShortCalendarDate,
} from './artifactAuthor.js';
import { cleanDocumentCatalog, searchCatalog } from './documentsCatalog.js';
import { workspaceArtifactRows } from './artifactGroups.js';

describe('artifactAuthor helpers', () => {
  const now = new Date('2026-12-06T12:00:00.000Z');
  beforeAll(() => setTimeFormat({ date: 'mdy' }));
  afterAll(() => setTimeFormat({ date: 'auto' }));

  it('formats known tools, human names, and unknown authorship cleanly', () => {
    expect(artifactActorName('user')).toBe('you');
    expect(artifactActorName('agent')).toBe('the AI');
    expect(artifactActorName('claude')).toBe('Claude');
    expect(artifactActorName('codex')).toBe('Codex');
    expect(artifactActorName('contextspace')).toBe('ContextSpace');
    expect(artifactActorName('Jonas Lind')).toBe('Jonas Lind');
    expect(artifactActorName('constructor')).toBe('Constructor');
    expect(artifactActorName('')).toBeUndefined();

    expect(artifactAuthorLabel('user')).toBe('By you');
    expect(artifactAuthorLabel('claude')).toBe('By Claude');
    expect(artifactAuthorLabel('codex')).toBe('By Codex');
    expect(artifactAuthorLabel('contextspace')).toBe('By ContextSpace');
    expect(artifactAuthorLabel('Jonas Lind')).toBe('By Jonas Lind');
    expect(artifactAuthorLabel(undefined)).toBeUndefined();
  });

  it('formats edited age with optional calendar date and distinct editor without repetition', () => {
    const twoDaysAgo = '2026-12-04T12:00:00.000Z';
    const tenMinAgo = '2026-12-06T11:50:00.000Z';

    expect(artifactShortCalendarDate(twoDaysAgo, now)).toBe('Dec 4');
    expect(artifactShortCalendarDate('2025-11-15T10:00:00.000Z', now)).toBe('Nov 15, 2025');

    expect(artifactEditedLabel({ modifiedAt: twoDaysAgo, author: 'claude', now })).toBe('edited 2 days ago');
    expect(artifactEditedLabel({ modifiedAt: twoDaysAgo, author: 'claude', now, includeDate: true })).toBe('edited 2 days ago (Dec 4)');
    expect(artifactEditedLabel({ modifiedAt: twoDaysAgo, now, includeDate: true, capitalize: true })).toBe('Edited 2 days ago (Dec 4)');

    // Distinct editor is surfaced clearly; same editor is not repeated
    expect(artifactEditedLabel({ modifiedAt: tenMinAgo, author: 'claude', updatedBy: 'user', now })).toBe('edited by you 10 min ago');
    expect(artifactEditedLabel({ modifiedAt: tenMinAgo, author: 'claude', updatedBy: 'user', now, includeDate: true })).toBe('edited by you 10 min ago (Dec 6)');
    expect(artifactEditedLabel({ modifiedAt: tenMinAgo, author: 'user', updatedBy: 'user', now })).toBe('edited 10 min ago');
    expect(artifactEditedLabel({ modifiedAt: '', author: undefined, updatedBy: 'user', now, capitalize: true })).toBe('Edited by you');
    expect(artifactEditedLabel({ modifiedAt: '', now })).toBe('');
  });

  it('preserves author and updatedBy in cleanDocumentCatalog and matches author queries in searchCatalog', () => {
    const catalog = cleanDocumentCatalog({
      items: [
        {
          path: 'notes/rollout.md',
          title: 'Currency rollout notes',
          kind: 'markdown',
          size: 200,
          modifiedAt: '2026-12-04T12:00:00.000Z',
          excerpt: 'EUR default.',
          author: 'claude',
        },
        {
          path: 'notes/checklist.md',
          title: 'Release checklist',
          kind: 'markdown',
          size: 150,
          modifiedAt: '2026-12-06T11:50:00.000Z',
          excerpt: 'Verify SEK.',
          author: 'user',
        },
        {
          path: 'notes/legacy.md',
          title: 'Legacy notes',
          kind: 'markdown',
          size: 100,
          modifiedAt: '2026-12-01T12:00:00.000Z',
          excerpt: 'Old note.',
        },
      ],
      folders: [],
      recent: [],
    });

    expect(catalog.items[0]?.author).toBe('claude');
    expect(catalog.items[1]?.author).toBe('user');
    expect(catalog.items[2]?.author).toBeUndefined();

    expect(artifactAuthorSearchText('user')).toContain('by you');
    expect(searchCatalog(catalog, 'claude').map((i) => i.path)).toEqual(['notes/rollout.md']);
    expect(searchCatalog(catalog, 'by you').map((i) => i.path)).toEqual(['notes/checklist.md']);
    expect(searchCatalog(catalog, 'codex')).toEqual([]);
  });

  it('merges AGENTS.md and CLAUDE.md author only when both sources establish the same author', () => {
    const base = {
      name: 'AGENTS.md',
      folder: '',
      kind: 'markdown' as const,
      size: 100,
      modifiedAt: '2026-12-04T10:00:00Z',
      title: 'Workspace',
      excerpt: '',
      evidence: false,
      editable: false,
    };
    const bothSame = workspaceArtifactRows(
      [
        { ...base, path: 'AGENTS.md', author: 'contextspace', updatedBy: 'claude', modifiedAt: '2026-12-04T10:00:00Z' },
        { ...base, path: 'CLAUDE.md', name: 'CLAUDE.md', author: 'contextspace', updatedBy: 'codex', modifiedAt: '2026-12-05T10:00:00Z' },
      ],
      [],
    );
    expect(bothSame[0]?.author).toBe('contextspace');
    expect(bothSame[0]?.updatedBy).toBe('codex');
    expect(bothSame[0]?.modifiedAt).toBe('2026-12-05T10:00:00Z');

    const oneMissing = workspaceArtifactRows(
      [
        { ...base, path: 'AGENTS.md' },
        { ...base, path: 'CLAUDE.md', name: 'CLAUDE.md', author: 'contextspace' },
      ],
      [],
    );
    expect(oneMissing[0]?.author).toBeUndefined();

    const differing = workspaceArtifactRows(
      [
        { ...base, path: 'AGENTS.md', author: 'contextspace' },
        { ...base, path: 'CLAUDE.md', name: 'CLAUDE.md', author: 'user' },
      ],
      [],
    );
    expect(differing[0]?.author).toBeUndefined();
  });
});
