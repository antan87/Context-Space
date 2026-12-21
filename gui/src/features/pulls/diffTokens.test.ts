import { describe, expect, it } from 'vitest';
import { colourableLanguage, diffSides, mergeSides, sliceColourizedLine } from './diffTokens.js';
import type { DiffFile } from './pullRequests.js';

const diff: DiffFile = { path: 'a.ts', binary: false, more: 0, hunks: [{ header: '', lines: [{ kind: '+', text: 'const a = 1;' }] }] };

describe('diff tokens', () => {
  it('only colours supported, non-binary, bounded diffs', () => {
    expect(colourableLanguage('a.ts', diff)).toBe('typescript');
    expect(colourableLanguage('a.unknown', diff)).toBeNull();
    expect(colourableLanguage('a.ts', { ...diff, more: 2999 })).toBe('typescript');
    expect(colourableLanguage('a.ts', { ...diff, more: 3000 })).toBeNull();
    expect(colourableLanguage('a.ts', { ...diff, binary: true })).toBeNull();
    expect(colourableLanguage('a.ts')).toBeNull();
  });
  it('retains the original source including tabs and markup', () => {
    expect(sliceColourizedLine('\t<script>', [{ length: 1, className: 'mtk1' }, { length: 8, className: 'mtk2' }])).toEqual([
      { text: '\t', className: 'mtk1' }, { text: '<script>', className: 'mtk2' },
    ]);
    expect(sliceColourizedLine('abc', [{ length: 4, className: 'mtk1' }])).toEqual([]);
  });
  it('reads removed and added lines as separate files, and gives each line its own side back', () => {
    // A removed "/*" must not make the added "if (ready) {" a comment.
    const lines = [
      { kind: '-', text: '/*' }, { kind: '+', text: 'if (ready) {' },
      { kind: ' ', text: 'doWork();' },
      { kind: '-', text: '*/' }, { kind: '+', text: '}' },
    ];
    expect(diffSides(lines)).toEqual({ old: ['/*', 'doWork();', '*/'], new: ['if (ready) {', 'doWork();', '}'] });
    expect(mergeSides(lines, ['o1', 'o2', 'o3'], ['n1', 'n2', 'n3'])).toEqual(['o1', 'n1', 'n2', 'o3', 'n3']);
  });
});
