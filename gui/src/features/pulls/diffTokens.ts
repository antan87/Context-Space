import { getLanguageFromPath } from '../changes/utils/languageDetector.js';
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
