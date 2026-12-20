import { describe, expect, it } from 'vitest';
import {
  fileKeyOf,
  formatFactLine,
  GO_TO_FILE_COMMAND,
  matchFile,
  parseGoToQuery,
  rankFiles,
  readRecentFiles,
  recordRecentFile,
  splitHighlighted,
  type GoToFileEntry,
} from './goToFileModel.js';

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
  };
}

describe('GO_TO_FILE_COMMAND', () => {
  it('exports the stable command identity', () => {
    expect(GO_TO_FILE_COMMAND).toEqual({
      id: 'contextspace.goToFile',
      title: 'Go to file',
      key: 'Ctrl+P',
    });
  });
});

describe('parseGoToQuery', () => {
  it('parses :N for the open file', () => {
    expect(parseGoToQuery(':40')).toEqual({ mode: 'line', line: 40 });
    expect(parseGoToQuery('  :12  ')).toEqual({ mode: 'line', line: 12 });
    expect(parseGoToQuery(':')).toEqual({ mode: 'line', line: null });
    expect(parseGoToQuery(':0')).toEqual({ mode: 'line', line: null });
    expect(parseGoToQuery(':abc')).toEqual({ mode: 'line', line: null });
  });

  it('parses name:N and trailing name: without losing the search query', () => {
    expect(parseGoToQuery('ChatMarkdown:40')).toEqual({ mode: 'files', query: 'ChatMarkdown', line: 40 });
    expect(parseGoToQuery('src/a.ts:11')).toEqual({ mode: 'files', query: 'src/a.ts', line: 11 });
    expect(parseGoToQuery('chat:')).toEqual({ mode: 'files', query: 'chat', line: null });
    expect(parseGoToQuery('chat:0')).toEqual({ mode: 'files', query: 'chat', line: null });
  });

  it('keeps plain file queries with no line number', () => {
    expect(parseGoToQuery('chat')).toEqual({ mode: 'files', query: 'chat', line: null });
    expect(parseGoToQuery('')).toEqual({ mode: 'files', query: '', line: null });
  });
});

describe('matchFile and rankFiles', () => {
  const files: GoToFileEntry[] = [
    { repo: 'NexusFlow', path: 'src/c/h/a/t/deep.ts' }, // fuzzy in path
    { repo: 'NexusFlow', path: 'src/other/c_h_a_t.ts' }, // fuzzy in name
    { repo: 'NexusFlow', path: 'gui/src/features/chat/notes.ts' }, // path contains
    { repo: 'NexusFlow', path: 'gui/src/features/chat/useChat.ts' }, // name contains
    { repo: 'NexusFlow', path: 'gui/src/components/ChatMarkdown.tsx' }, // name starts with
  ];

  it('orders matches: name starts with > name contains > path contains > fuzzy name > fuzzy path', () => {
    const ranked = rankFiles(files, 'chat', {
      recent: [],
      openPrKeys: new Set(),
      openPrFiles: [],
    });
    expect(ranked.map((r) => r.entry.path)).toEqual([
      'gui/src/components/ChatMarkdown.tsx',
      'gui/src/features/chat/useChat.ts',
      'gui/src/features/chat/notes.ts',
      'src/other/c_h_a_t.ts',
      'src/c/h/a/t/deep.ts',
    ]);
  });

  it('computes exact bold ranges for name, fuzzy, and path matches', () => {
    const starts = matchFile({ repo: 'NexusFlow', path: 'gui/src/components/ChatMarkdown.tsx' }, 'chat');
    expect(starts?.nameRanges).toEqual([[0, 4]]);
    expect(starts?.folderRanges).toEqual([]);
    expect(splitHighlighted('ChatMarkdown.tsx', starts!.nameRanges)).toEqual([
      { text: 'Chat', matched: true },
      { text: 'Markdown.tsx', matched: false },
    ]);

    const fuzzy = matchFile({ repo: 'NexusFlow', path: 'gui/src/components/ChatMarkdown.tsx' }, 'cmk');
    expect(fuzzy?.nameRanges).toEqual([[0, 1], [4, 5], [7, 8]]);
    expect(
      splitHighlighted('ChatMarkdown.tsx', fuzzy!.nameRanges)
        .filter((s) => s.matched)
        .map((s) => s.text)
        .join(''),
    ).toBe('CMk');

    const pathContains = matchFile({ repo: 'NexusFlow', path: 'gui/src/features/chat/notes.ts' }, 'chat');
    expect(pathContains?.folderRanges).toEqual([[17, 21]]);
    expect(pathContains?.nameRanges).toEqual([]);
  });

  it('matches queries containing "/" against the path (and falls back to repo/path)', () => {
    const candidates: GoToFileEntry[] = [
      { repo: 'NexusFlow', path: 'gui/src/features/board/notes.ts' },
      { repo: 'NexusFlow', path: 'src/features/board/notes.ts' },
      { repo: 'DocsRepo', path: 'guides/intro.md' },
    ];
    const ranked = rankFiles(candidates, 'board/notes', {
      recent: [],
      openPrKeys: new Set(),
      openPrFiles: [],
    });
    expect(ranked.map((r) => r.entry.path)).toEqual([
      'src/features/board/notes.ts',
      'gui/src/features/board/notes.ts',
    ]);
    expect(ranked[0]!.folderRanges).toEqual([[13, 18]]);
    expect(ranked[0]!.nameRanges).toEqual([[0, 5]]);

    const repoQuery = rankFiles(candidates, 'DocsRepo/guides', {
      recent: [],
      openPrKeys: new Set(),
      openPrFiles: [],
    });
    expect(repoQuery).toHaveLength(1);
    expect(repoQuery[0]!.entry).toEqual({ repo: 'DocsRepo', path: 'guides/intro.md' });
    expect(repoQuery[0]!.repoRanges).toEqual([[0, 8]]);
    expect(repoQuery[0]!.folderRanges).toEqual([[0, 6]]);
  });

  it('breaks ties with open PR files first, then shorter paths', () => {
    const candidates: GoToFileEntry[] = [
      { repo: 'NexusFlow', path: 'a/b/c/d/chat.ts' },
      { repo: 'NexusFlow', path: 'x/chat.ts' },
      { repo: 'NexusFlow', path: 'very/deep/folder/chat.ts' },
    ];
    const prEntry = candidates[2]!;
    const ranked = rankFiles(candidates, 'chat', {
      recent: [],
      openPrKeys: new Set([fileKeyOf(prEntry)]),
      openPrFiles: [prEntry],
    });
    expect(ranked.map((r) => r.entry.path)).toEqual([
      'very/deep/folder/chat.ts', // open PR wins tie
      'x/chat.ts', // shorter path wins remaining tie
      'a/b/c/d/chat.ts',
    ]);
  });

  it('handles empty query: recent (newest first, max 5) -> open PR files -> first 50 files', () => {
    const all: GoToFileEntry[] = Array.from({ length: 60 }, (_, i) => ({
      repo: 'NexusFlow',
      path: `src/f${i}.ts`,
    }));

    // Neither recent nor PR -> first 50 files
    const fallback = rankFiles(all, '', { recent: [], openPrKeys: new Set(), openPrFiles: [] });
    expect(fallback).toHaveLength(50);
    expect(fallback[0]!.entry.path).toBe('src/f0.ts');

    // Recent + PR -> recent first (deduped against PR), then remaining PR files
    const recent = [all[10]!, all[2]!];
    const prFiles = [all[2]!, all[5]!, all[9]!];
    const ranked = rankFiles(all, '', {
      recent,
      openPrKeys: new Set(prFiles.map(fileKeyOf)),
      openPrFiles: prFiles,
    });
    expect(ranked.map((r) => r.entry.path)).toEqual(['src/f10.ts', 'src/f2.ts', 'src/f5.ts', 'src/f9.ts']);
  });
});

describe('recent files persistence', () => {
  it('stores up to 5 recent files per workspace, newest first, deduplicated', () => {
    const storage = createMemoryStorage();
    for (let i = 0; i < 7; i++) {
      recordRecentFile('ws-a', { repo: 'NexusFlow', path: `src/f${i}.ts` }, storage);
    }
    expect(readRecentFiles('ws-a', storage).map((e) => e.path)).toEqual([
      'src/f6.ts',
      'src/f5.ts',
      'src/f4.ts',
      'src/f3.ts',
      'src/f2.ts',
    ]);

    // Re-picking an existing file moves it to the top without duplicating
    recordRecentFile('ws-a', { repo: 'NexusFlow', path: 'src/f3.ts' }, storage);
    expect(readRecentFiles('ws-a', storage).map((e) => e.path)).toEqual([
      'src/f3.ts',
      'src/f6.ts',
      'src/f5.ts',
      'src/f4.ts',
      'src/f2.ts',
    ]);

    // Scoped per workspace
    expect(readRecentFiles('ws-b', storage)).toEqual([]);
  });

  it('handles corrupt localStorage gracefully', () => {
    const storage = createMemoryStorage();
    storage.setItem('contextspace.go-to-file.recent.v1.ws-a', '{not valid json');
    expect(readRecentFiles('ws-a', storage)).toEqual([]);
  });
});

describe('formatFactLine', () => {
  it('formats commit and line count and omits absent fields', () => {
    expect(
      formatFactLine(
        { path: 'src/a.ts', commit: { sha: 'fe5116de', at: '2026-12-19T08:00:00Z', subject: 'Fix chat' }, lines: 344 },
        () => '2 h ago',
      ),
    ).toBe('fe5116de · 2 h ago · Fix chat · 344 lines');

    expect(formatFactLine({ path: 'src/new.ts', lines: 1 })).toBe('1 line');
    expect(formatFactLine(undefined)).toBe('');
  });
});
