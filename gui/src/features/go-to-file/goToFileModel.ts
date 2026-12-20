import { whenText } from '../plan/planView.js';

export const GO_TO_FILE_COMMAND = {
  id: 'contextspace.goToFile',
  title: 'Go to file',
  key: 'Ctrl+P',
} as const;

export const MAX_RENDERED_ROWS = 50;
export const MAX_RECENT_FILES = 5;
export const MAX_FACTS_PER_CALL = 20;

export interface GoToFileEntry {
  repo: string;
  path: string;
}

export interface GoToFileProblem {
  repo: string;
  problem: string;
}

export interface GoToFileListResponse {
  files: GoToFileEntry[];
  truncated: boolean;
  problems: GoToFileProblem[];
}

export interface GoToFileFact {
  path: string;
  commit?: { sha: string; at: string; subject: string };
  lines?: number;
}

export interface GoToFileFactsResponse {
  facts: GoToFileFact[];
}

export interface GoToFilePrMeta {
  number: number;
  additions: number;
  deletions: number;
  comments: number;
}

export type TextRange = readonly [start: number, end: number];

export type ParsedGoToQuery =
  | { mode: 'line'; line: number | null }
  | { mode: 'files'; query: string; line: number | null };

export interface RankedFileMatch {
  entry: GoToFileEntry;
  key: string;
  tier: number;
  inPr: boolean;
  nameRanges: TextRange[];
  folderRanges: TextRange[];
  repoRanges: TextRange[];
}

export function fileKeyOf(entry: GoToFileEntry): string {
  return `${entry.repo}\0${entry.path}`;
}

export function fileNameOf(filePath: string): string {
  const slash = filePath.lastIndexOf('/');
  return slash >= 0 ? filePath.slice(slash + 1) : filePath;
}

export function folderOf(filePath: string): string {
  const slash = filePath.lastIndexOf('/');
  return slash >= 0 ? filePath.slice(0, slash) : '';
}

/**
 * Parses `:N` (line in the currently open file) and `name:N` (file search + line number).
 * A trailing `:` with no digits yet (`chat:`) keeps the file search alive while the user types digits.
 */
export function parseGoToQuery(raw: string): ParsedGoToQuery {
  const trimmed = raw.trim();
  if (trimmed.startsWith(':')) {
    const rest = trimmed.slice(1).trim();
    if (/^\d+$/.test(rest)) {
      const n = Number.parseInt(rest, 10);
      return { mode: 'line', line: n > 0 ? n : null };
    }
    return { mode: 'line', line: null };
  }
  const withLine = trimmed.match(/^(.+?):(\d*)$/);
  if (withLine) {
    const query = withLine[1]!.trim();
    const digits = withLine[2]!;
    if (query.length > 0) {
      const parsed = digits.length > 0 ? Number.parseInt(digits, 10) : null;
      return { mode: 'files', query, line: parsed && parsed > 0 ? parsed : null };
    }
  }
  return { mode: 'files', query: trimmed, line: null };
}

function coalesceIndices(indices: number[]): TextRange[] {
  if (indices.length === 0) return [];
  const ranges: TextRange[] = [];
  let start = indices[0]!;
  let end = start + 1;
  for (let i = 1; i < indices.length; i++) {
    const idx = indices[i]!;
    if (idx === end) {
      end = idx + 1;
    } else {
      ranges.push([start, end]);
      start = idx;
      end = idx + 1;
    }
  }
  ranges.push([start, end]);
  return ranges;
}

function fuzzyIndices(haystackLower: string, needleLower: string): number[] | null {
  const positions: number[] = [];
  let qi = 0;
  for (let i = 0; i < haystackLower.length && qi < needleLower.length; i++) {
    if (haystackLower.charCodeAt(i) === needleLower.charCodeAt(qi)) {
      positions.push(i);
      qi++;
    }
  }
  return qi === needleLower.length ? positions : null;
}

function splitPathIndices(pathLength: number, folderLength: number, indices: number[]): {
  folderRanges: TextRange[];
  nameRanges: TextRange[];
} {
  const nameStart = folderLength > 0 ? folderLength + 1 : 0;
  const folderIdx: number[] = [];
  const nameIdx: number[] = [];
  for (const idx of indices) {
    if (idx < 0 || idx >= pathLength) continue;
    if (folderLength > 0 && idx < folderLength) {
      folderIdx.push(idx);
    } else if (idx >= nameStart) {
      nameIdx.push(idx - nameStart);
    }
  }
  return {
    folderRanges: coalesceIndices(folderIdx),
    nameRanges: coalesceIndices(nameIdx),
  };
}

function splitPathSpan(pathLength: number, folderLength: number, start: number, end: number): {
  folderRanges: TextRange[];
  nameRanges: TextRange[];
} {
  const indices: number[] = [];
  for (let i = start; i < end; i++) indices.push(i);
  return splitPathIndices(pathLength, folderLength, indices);
}

function splitFullIndices(
  repoLength: number,
  pathLength: number,
  folderLength: number,
  indices: number[],
): { repoRanges: TextRange[]; folderRanges: TextRange[]; nameRanges: TextRange[] } {
  const repoIdx: number[] = [];
  const pathIdx: number[] = [];
  const pathOffset = repoLength + 1;
  for (const idx of indices) {
    if (idx < repoLength) repoIdx.push(idx);
    else if (idx >= pathOffset) pathIdx.push(idx - pathOffset);
  }
  const { folderRanges, nameRanges } = splitPathIndices(pathLength, folderLength, pathIdx);
  return { repoRanges: coalesceIndices(repoIdx), folderRanges, nameRanges };
}

export interface FileMatchResult {
  tier: number;
  nameRanges: TextRange[];
  folderRanges: TextRange[];
  repoRanges: TextRange[];
}

/**
 * Matches a file against a non-empty search query:
 * - Queries containing `/` match against the path (with `repo/path` fallback).
 * - Other queries match by file name first, then path, then fuzzy letters in order:
 *   5: name starts with query
 *   4: name contains query
 *   3: path contains query
 *   2: letters in order in name
 *   1: letters in order in path
 */
export function matchFile(entry: GoToFileEntry, rawQuery: string): FileMatchResult | null {
  const qLower = rawQuery.trim().toLowerCase();
  if (!qLower) return null;

  const filePath = entry.path;
  const folder = folderOf(filePath);
  const name = fileNameOf(filePath);
  const pathLower = filePath.toLowerCase();
  const nameLower = name.toLowerCase();

  if (qLower.includes('/')) {
    if (pathLower.startsWith(qLower)) {
      const { folderRanges, nameRanges } = splitPathSpan(filePath.length, folder.length, 0, qLower.length);
      return { tier: 4, nameRanges, folderRanges, repoRanges: [] };
    }
    const pathIdx = pathLower.indexOf(qLower);
    if (pathIdx >= 0) {
      const { folderRanges, nameRanges } = splitPathSpan(filePath.length, folder.length, pathIdx, pathIdx + qLower.length);
      return { tier: 3, nameRanges, folderRanges, repoRanges: [] };
    }
    const pathFuzzy = fuzzyIndices(pathLower, qLower);
    if (pathFuzzy) {
      const { folderRanges, nameRanges } = splitPathIndices(filePath.length, folder.length, pathFuzzy);
      return { tier: 1, nameRanges, folderRanges, repoRanges: [] };
    }
    const fullLower = `${entry.repo.toLowerCase()}/${pathLower}`;
    const fullIdx = fullLower.indexOf(qLower);
    if (fullIdx >= 0) {
      const span = Array.from({ length: qLower.length }, (_, k) => fullIdx + k);
      return { tier: 2, ...splitFullIndices(entry.repo.length, filePath.length, folder.length, span) };
    }
    const fullFuzzy = fuzzyIndices(fullLower, qLower);
    if (fullFuzzy) {
      return { tier: 0.5, ...splitFullIndices(entry.repo.length, filePath.length, folder.length, fullFuzzy) };
    }
    return null;
  }

  if (nameLower.startsWith(qLower)) {
    return { tier: 5, nameRanges: [[0, qLower.length]], folderRanges: [], repoRanges: [] };
  }
  const nameIdx = nameLower.indexOf(qLower);
  if (nameIdx >= 0) {
    return { tier: 4, nameRanges: [[nameIdx, nameIdx + qLower.length]], folderRanges: [], repoRanges: [] };
  }
  const pathIdx = pathLower.indexOf(qLower);
  if (pathIdx >= 0) {
    const { folderRanges, nameRanges } = splitPathSpan(filePath.length, folder.length, pathIdx, pathIdx + qLower.length);
    return { tier: 3, nameRanges, folderRanges, repoRanges: [] };
  }
  const nameFuzzy = fuzzyIndices(nameLower, qLower);
  if (nameFuzzy) {
    return { tier: 2, nameRanges: coalesceIndices(nameFuzzy), folderRanges: [], repoRanges: [] };
  }
  const pathFuzzy = fuzzyIndices(pathLower, qLower);
  if (pathFuzzy) {
    const { folderRanges, nameRanges } = splitPathIndices(filePath.length, folder.length, pathFuzzy);
    return { tier: 1, nameRanges, folderRanges, repoRanges: [] };
  }
  return null;
}

export interface RankFilesOptions {
  recent: readonly GoToFileEntry[];
  openPrKeys: ReadonlySet<string>;
  openPrFiles: readonly GoToFileEntry[];
  limit?: number;
}

/**
 * Produces the ordered list of rows to render (at most `limit`, default 50).
 * Empty query: recent files (newest first, up to 5) -> open PR files -> if neither, first files of the list.
 * Non-empty query: matched tier descending -> open PR files first -> shorter paths -> path order.
 */
export function rankFiles(
  files: readonly GoToFileEntry[],
  query: string,
  options: RankFilesOptions,
): RankedFileMatch[] {
  const limit = options.limit ?? MAX_RENDERED_ROWS;
  const trimmed = query.trim();

  if (!trimmed) {
    const byKey = new Map<string, GoToFileEntry>();
    for (const file of files) byKey.set(fileKeyOf(file), file);

    const picked: RankedFileMatch[] = [];
    const seen = new Set<string>();
    const pushIfListed = (entry: GoToFileEntry) => {
      const key = fileKeyOf(entry);
      if (seen.has(key)) return;
      const listed = byKey.get(key);
      if (!listed) return;
      seen.add(key);
      picked.push({
        entry: listed,
        key,
        tier: 0,
        inPr: options.openPrKeys.has(key),
        nameRanges: [],
        folderRanges: [],
        repoRanges: [],
      });
    };

    for (const r of options.recent.slice(0, MAX_RECENT_FILES)) {
      pushIfListed(r);
      if (picked.length >= limit) return picked;
    }
    for (const prFile of options.openPrFiles) {
      pushIfListed(prFile);
      if (picked.length >= limit) return picked;
    }
    if (picked.length > 0) return picked;

    for (const file of files) {
      const key = fileKeyOf(file);
      picked.push({
        entry: file,
        key,
        tier: 0,
        inPr: options.openPrKeys.has(key),
        nameRanges: [],
        folderRanges: [],
        repoRanges: [],
      });
      if (picked.length >= limit) break;
    }
    return picked;
  }

  const matched: RankedFileMatch[] = [];
  for (const entry of files) {
    const res = matchFile(entry, trimmed);
    if (!res) continue;
    const key = fileKeyOf(entry);
    matched.push({
      entry,
      key,
      tier: res.tier,
      inPr: options.openPrKeys.has(key),
      nameRanges: res.nameRanges,
      folderRanges: res.folderRanges,
      repoRanges: res.repoRanges,
    });
  }

  matched.sort((a, b) =>
    b.tier - a.tier
    || Number(b.inPr) - Number(a.inPr)
    || a.entry.path.length - b.entry.path.length
    || a.entry.path.localeCompare(b.entry.path)
    || a.entry.repo.localeCompare(b.entry.repo),
  );

  return matched.slice(0, limit);
}

/** Splits text into alternating unmatched and matched segments for bold rendering. */
export function splitHighlighted(text: string, ranges: readonly TextRange[]): Array<{ text: string; matched: boolean }> {
  if (!text || ranges.length === 0) return text ? [{ text, matched: false }] : [];
  const segments: Array<{ text: string; matched: boolean }> = [];
  let cursor = 0;
  for (const [rawStart, rawEnd] of ranges) {
    const start = Math.max(cursor, Math.min(text.length, rawStart));
    const end = Math.max(start, Math.min(text.length, rawEnd));
    if (start > cursor) segments.push({ text: text.slice(cursor, start), matched: false });
    if (end > start) segments.push({ text: text.slice(start, end), matched: true });
    cursor = end;
  }
  if (cursor < text.length) segments.push({ text: text.slice(cursor), matched: false });
  return segments;
}

const RECENT_STORAGE_PREFIX = 'contextspace.go-to-file.recent.v1.';

export function recentStorageKey(workspaceId: string): string {
  return `${RECENT_STORAGE_PREFIX}${workspaceId}`;
}

function defaultStorage(): Storage | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

export function readRecentFiles(workspaceId: string, storage: Storage | null = defaultStorage()): GoToFileEntry[] {
  if (!workspaceId || !storage) return [];
  try {
    const raw = storage.getItem(recentStorageKey(workspaceId));
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<string>();
    const out: GoToFileEntry[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue;
      const repo = (item as { repo?: unknown }).repo;
      const filePath = (item as { path?: unknown }).path;
      if (typeof repo !== 'string' || typeof filePath !== 'string' || !repo || !filePath) continue;
      const entry = { repo, path: filePath };
      const key = fileKeyOf(entry);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(entry);
      if (out.length >= MAX_RECENT_FILES) break;
    }
    return out;
  } catch {
    return [];
  }
}

export function recordRecentFile(
  workspaceId: string,
  entry: GoToFileEntry,
  storage: Storage | null = defaultStorage(),
): GoToFileEntry[] {
  if (!workspaceId || !entry.repo || !entry.path) return readRecentFiles(workspaceId, storage);
  const existing = readRecentFiles(workspaceId, storage);
  const targetKey = fileKeyOf(entry);
  const next = [entry, ...existing.filter((item) => fileKeyOf(item) !== targetKey)].slice(0, MAX_RECENT_FILES);
  if (storage) {
    try {
      storage.setItem(recentStorageKey(workspaceId), JSON.stringify(next));
    } catch {
      /* Storage may be unavailable or full. */
    }
  }
  return next;
}

export function formatFactLine(
  fact: GoToFileFact | undefined,
  formatWhen: (at: string) => string = whenText,
): string {
  if (!fact) return '';
  const parts: string[] = [];
  if (fact.commit?.sha) parts.push(fact.commit.sha);
  if (fact.commit?.at) {
    const relative = formatWhen(fact.commit.at);
    if (relative) parts.push(relative);
  }
  if (fact.commit?.subject) parts.push(fact.commit.subject);
  if (typeof fact.lines === 'number') {
    parts.push(`${fact.lines} ${fact.lines === 1 ? 'line' : 'lines'}`);
  }
  return parts.join(' · ');
}
