import { getLanguageFromPath } from '../../lib/content/languageDetector.js';
import type { DiffFile } from './pullRequests.js';

export const MAX_COLOURED_LINES = 3000;

export function colourableLanguage(path: string, diff?: DiffFile): string | null {
  const language = getLanguageFromPath(path);
  const count = diff ? diff.more + diff.hunks.reduce((sum, hunk) => sum + hunk.lines.length, 0) : 0;
  return !diff || diff.binary || !count || count > MAX_COLOURED_LINES || language === 'plaintext' ? null : language;
}

export interface DiffToken { text: string; className: string }

/** Monaco's colourizer renders one outer span per line, followed by a br. Keep only
 * colour classes and slice the original source, retaining tabs and whitespace exactly. */
export function parseColourizedLines(lines: string[], html: string): DiffToken[][] {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const rendered = Array.from(doc.body.children).filter((node) => node.tagName === 'SPAN');
  return lines.map((line, index) => {
    const spans = rendered[index]?.querySelectorAll('span');
    if (!spans) return [];
    return sliceColourizedLine(line, Array.from(spans, (span) => ({
      length: span.textContent?.length ?? 0,
      className: Array.from(span.classList).find((name) => /^mtk\d+$/.test(name)) ?? '',
    })));
  });
}

export function sliceColourizedLine(line: string, spans: { length: number; className: string }[]): DiffToken[] {
  let offset = 0;
  const tokens = spans.map(({ length, className }) => {
    const text = line.slice(offset, offset + length);
    offset += length;
    return { text, className };
  });
  // Monaco can render control characters differently. Preserve the source in that case.
  return offset === line.length ? tokens : [];
}

export interface DiffSourceLine { kind: string; text: string }

/** The old file's lines (unchanged and removed) and the new file's (unchanged and added), each in order, so a
 * comment or string that spans lines is read within one file and a removed delimiter never colours added code. */
export function diffSides(lines: DiffSourceLine[]): { old: string[]; new: string[] } {
  return {
    old: lines.filter((line) => line.kind !== '+').map((line) => line.text),
    new: lines.filter((line) => line.kind !== '-').map((line) => line.text),
  };
}

/** Each shown line's tokens from its own side: removed lines from the old stream, the others from the new one. */
export function mergeSides<T>(lines: DiffSourceLine[], old: T[], added: T[]): T[] {
  let o = 0;
  let n = 0;
  return lines.map((line) => {
    if (line.kind === '-') return old[o++]!;
    if (line.kind === '+') return added[n++]!;
    o++;
    return added[n++]!;
  });
}
