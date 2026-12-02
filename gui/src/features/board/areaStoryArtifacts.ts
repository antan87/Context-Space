import { plainText } from '../../lib/plainText.js';
import { bylineText, parseCommitNodeId, type ReaderTarget } from './boardActions.js';
import type { StoryEntry } from './areaStory.js';
import type { WorkspaceFileEntry } from './boardData.js';
import { isFolderFallback, isPicturePath, pictureName, type CommitData, type FileCardData, type LaneCard } from './boardLayout.js';
import { classifyWorkspaceFile, normalizeWorkspaceFilePath, stepWorkspaceFileNodeId } from './workspaceFilesArea.js';

export const FINE_TUNING = 'design/plans/fine-tuning.md';

const MODES = new Map([
  ['board', 'Board'], ['split', 'Split'], ['pane', 'pane'],
  ['full', 'Full'], ['fullscreen', 'Full screen'], ['terminal', 'Terminal'],
]);
const WIDTH = /^\d{3,4}(?:x\d+)?$/;
const THEME = /^(dark|light)$/;
const SLICE = /^[a-z]+\d+[a-z]?\d?$/i;
const fileName = (path: string) => path.split('/').at(-1) ?? path;
const folderOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf('/')));
const sentenceCase = (words: string) => words.charAt(0).toUpperCase() + words.slice(1);
const compactLabel = (label: string) => label.toLowerCase().replace(/[-_]/g, '');

function pictureLabels(stepLabel?: string): string[] {
  if (!stepLabel) return [];
  // A step such as DB-AI-app also uses DB-AI as the prefix on its pictures.
  const short = stepLabel.match(/^[A-Z]{2,}(?:-[A-Z]{2,})+/)?.[0];
  return [stepLabel, ...(short && short !== stepLabel ? [short] : [])].map(compactLabel);
}

/** Size tokens can appear anywhere. Keep every other token, including suffixes such as "step", in the identity. */
export function pictureIdentity(path: string, labels: readonly string[] = []): { key: string; title?: string; place: string; label?: string } {
  const normalized = normalizeWorkspaceFilePath(path);
  const tokens = pictureName(normalized).split('-');
  const identity: string[] = [];
  let width: string | undefined;
  let mode: string | undefined;
  let theme: string | undefined;
  let repeatedMode = false;
  for (const token of tokens) {
    const lower = token.toLowerCase();
    const place = MODES.get(lower);
    if (!width && WIDTH.test(lower)) width = lower.replace('x', '×');
    else if (!mode && place) mode = place;
    else if (!theme && THEME.test(lower)) theme = lower;
    else if (token) {
      identity.push(token);
      repeatedMode ||= Boolean(place);
    }
  }
  const place = [width, mode].filter(Boolean).join(' ');
  const label = [place, theme].filter(Boolean).join(' · ');
  const labelEnd = identity.findLastIndex((_, index) => labels.includes(compactLabel(identity.slice(0, index + 1).join(''))));
  const subject = identity.slice(labelEnd + 1);
  while (subject.length && SLICE.test(subject[0]!)) subject.shift();
  const title = sentenceCase(subject.join(' ').replace(/_+/g, ' ').trim()) || undefined;
  // With a repeated mode, the first mode also distinguishes subjects like live Board and live Terminal.
  return label
    ? { key: JSON.stringify([folderOf(normalized), identity.map((token) => token.toLowerCase()), ...(repeatedMode ? [mode] : [])]), title, place, label }
    : { key: normalized, title, place };
}

export interface PictureVariant {
  path: string;
  filename: string;
  label?: string;
  item: LaneCard;
  ids: string[];
}

export interface PictureTile {
  key: string;
  title: string;
  fresh: boolean;
  variants: PictureVariant[];
}

const SIZE_WIDTH = '\\d{3,4}(?:[x×]\\d+)?(?:px)?';
const SIZE_TOKEN = `(?:${SIZE_WIDTH}|board|split|pane|full(?: ?screen)?|terminal|dark|light)`;
const SIZE_WORDS = `${SIZE_TOKEN}(?:[\\s,·/-]+(?:${SIZE_TOKEN}|in))*`;
const SIZE_PHRASE = new RegExp(`^(?:(?:at|in|on)\\s+)?${SIZE_WORDS}$`, 'i');
const TRAILING_SIZE = new RegExp(`(?:\\s*\\((?:(?:at|in|on)\\s+)?${SIZE_WORDS}\\)|(?:\\s+(?:at|in|on)\\s+|[,·]\\s*)${SIZE_WORDS}|\\s+${SIZE_WIDTH}(?:[\\s,·/-]+${SIZE_TOKEN})*)[.!]?$`, 'i');

function headingWords(text: string, labels: readonly string[]): string | undefined {
  if (SIZE_PHRASE.test(text.replace(/[.!]$/, ''))) return;
  const words = text.replace(TRAILING_SIZE, '').trim();
  if (words && /[\p{L}\p{N}]/u.test(words) && !SLICE.test(words) && !labels.includes(compactLabel(words))) return words;
}

function subjectHeading(text: string, labels: readonly string[]): string | undefined {
  const subject = headingWords(text, labels);
  if (!subject) return;
  const firstClause = subject.split(/[,;](?=\s)|[.!?](?=\s|$)/, 1)[0]!;
  if (firstClause.length <= 60) return sentenceCase(firstClause);
  const boundary = firstClause.lastIndexOf(' ', 60);
  return boundary > 0 ? `${sentenceCase(firstClause.slice(0, boundary))}…` : sentenceCase(firstClause);
}

function writtenTitle(data: FileCardData, labels: readonly string[]): string | undefined {
  const title = plainText(data.title ?? '').trim();
  if (!title || isPicturePath(title) || isFolderFallback(title, data.path)) return;
  const path = normalizeWorkspaceFilePath(data.path);
  if ([path, fileName(path), pictureName(path)].includes(normalizeWorkspaceFilePath(title))) return;
  const colon = title.indexOf(': ');
  if (colon > 0 && SIZE_PHRASE.test(title.slice(0, colon))) return subjectHeading(title.slice(colon + 2), labels);
  return headingWords(title, labels);
}

function descriptionLead(data: FileCardData, labels: readonly string[]): string | undefined {
  const words = plainText(data.text ?? '').trim();
  if (!words || isFolderFallback(words, data.path)) return;
  const colon = words.indexOf(': ');
  if (colon <= 0) return headingWords(words, labels);
  const lead = words.slice(0, colon);
  const heading = headingWords(lead, labels);
  if (heading && !/^opened$/i.test(heading)) return heading;
  return subjectHeading(words.slice(colon + 2), labels);
}

/** The input retains the Reader's order. Only the grid folds variants together. */
export function groupPictures(items: readonly LaneCard[], stepLabel?: string): PictureTile[] {
  type Tile = Omit<PictureTile, 'title'> & { title?: string; commonPlace: string; titleWords?: string; description?: string };
  const tiles: Tile[] = [];
  const byKey = new Map<string, Tile[]>();
  const byPath = new Map<string, { tile: Tile; variant: PictureVariant }>();
  const labels = pictureLabels(stepLabel);
  for (const item of items) {
    const data = item.data as FileCardData;
    const path = normalizeWorkspaceFilePath(data.path);
    const { key, title, place, label } = pictureIdentity(path, labels);
    const existing = byPath.get(path);
    const siblings = byKey.get(key) ?? [];
    let tile = existing?.tile ?? siblings.find((candidate) => !candidate.variants.some((variant) => variant.label === label));
    if (!tile) {
      tile = { key: siblings.length ? JSON.stringify([key, path]) : key, title, commonPlace: place, fresh: false, variants: [] };
      siblings.push(tile);
      byKey.set(key, siblings);
      tiles.push(tile);
    }
    tile.fresh ||= Boolean(data.fresh);
    tile.titleWords ??= writtenTitle(data, labels);
    tile.description ??= descriptionLead(data, labels);
    if (existing) {
      existing.variant.ids.push(item.id);
      continue;
    }
    if (tile.commonPlace !== place) tile.commonPlace = '';
    const variant = { path, filename: fileName(path), label, item, ids: [item.id] };
    tile.variants.push(variant);
    byPath.set(path, { tile, variant });
  }
  return tiles.map(({ titleWords, description, commonPlace, ...tile }) => ({
    ...tile, title: titleWords ?? description ?? tile.title ?? (commonPlace ? `Picture · ${commonPlace}` : 'Picture'),
  }));
}

export function pictureCounts(tiles: readonly PictureTile[]): string {
  const pictures = tiles.reduce((count, tile) => count + tile.variants.length, 0);
  return `${tiles.length} ${tiles.length === 1 ? 'thing' : 'things'} shown · ${pictures} ${pictures === 1 ? 'picture' : 'pictures'}`;
}

const DAY = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' });
const dateTogether = (date?: string) => date?.replace(/\s+/g, '\u00a0');
const displayDay = (at?: string) => at && Number.isFinite(Date.parse(at)) ? dateTogether(DAY.format(new Date(at))) : '';
const displayMeta = (...parts: Array<string | undefined>) => parts.filter(Boolean).join(' · ');

export interface MadeTarget {
  ids: string[];
  target: ReaderTarget;
}

type MadeKind = 'Packet' | 'Evidence' | 'Commit' | 'Mock' | 'Reviews' | 'Document' | 'Left for later';
export interface MadeRow {
  id: string;
  kind: MadeKind;
  name: string;
  meta: string;
  targets: MadeTarget[];
  pictures?: CommitData['pictures'];
  author?: CommitData['author'];
  modifiedAt?: string;
  fresh?: boolean;
  archived?: boolean;
  pinned?: boolean;
}

const EVIDENCE = /^(design\/evidence\/[^/]+)\//;
const REVIEW = /^review(?:\d+)?(?:-[\w-]+)?\.md$/i;
const isReview = (name: string) => REVIEW.test(name) && !/(?:^|-)prompt(?:-|\.md$)/i.test(name);

export function isMadeFile(item: LaneCard): boolean {
  if (item.type !== 'file') return false;
  const data = item.data as FileCardData;
  const group = data.group ?? classifyWorkspaceFile(data.path);
  return group === 'documents' || group === 'pages' || data.fileType === 'markdown';
}

/** ATX Markdown headings, with their optional date, outside fenced code blocks. */
export function leftoverHeading(label: string, markdown?: string): { title: string; date?: string } | undefined {
  if (!markdown) return;
  let fence: string | undefined;
  const expected = `${label} leftovers`;
  for (const line of markdown.split(/\r?\n/)) {
    const opening = /^ {0,3}(\x60{3,}|~{3,})(.*)$/.exec(line);
    if (opening) {
      if (!fence) fence = opening[1];
      else if (opening[1]!.startsWith(fence) && !opening[2]!.trim()) fence = undefined;
      continue;
    }
    if (fence) continue;
    const heading = /^ {0,3}#{1,6}\s+(.+?)\s*(?:\s+#+)?$/.exec(line)?.[1];
    if (!heading) continue;
    const date = /\s+\((\d{1,2}\s+[A-Z][a-z]{2}(?:\s+\d{4})?)\)$/.exec(heading);
    if ((date ? heading.slice(0, date.index) : heading) === expected) return { title: heading, date: date?.[1] };
  }
}

const SHA = /(?<![\w./-])[0-9a-f]{7,64}(?![\w/-]|\.[\w])/gi;
export const lineShas = (line: string) => Array.from(line.matchAll(SHA), (match) => match[0].toLowerCase());
export const matchesLineSha = (sha: string, token: string) => token === sha.toLowerCase() || token === sha.toLowerCase().slice(0, 7);

function pushDate(line: string, sha: string): string | undefined {
  for (const match of line.matchAll(SHA)) {
    if (matchesLineSha(sha, match[0].toLowerCase())) {
      const date = /^\x60?,\s*pushed,\s*(\d{1,2} [A-Z][a-z]{2})\b/.exec(line.slice(match.index + match[0].length));
      if (date) return date[1];
    }
  }
}

export function madeInStep(entry: StoryEntry, files: readonly WorkspaceFileEntry[], markdown?: string): MadeRow[] {
  const byPath = new Map<string, MadeTarget & { modifiedAt?: string; fresh?: boolean; archived?: boolean; pinned?: boolean }>();
  const inventory = new Map(files.map((file) => [normalizeWorkspaceFilePath(file.path), file]));
  const evidence = new Set<string>();
  const commits = new Map<string, MadeRow>();
  const rows: MadeRow[] = [];
  const stepKey = entry.stepKey;
  const details = new Set(Array.from((entry.text ?? '').matchAll(/(?<!!)\[details\]\(([^)]+)\)/gi), (match) => normalizeWorkspaceFilePath(match[1]!)));
  const addFile = (path: string, data?: FileCardData, id?: string) => {
    const existing = byPath.get(path);
    if (existing) {
      if (id && !existing.ids.includes(id)) existing.ids.push(id);
      existing.fresh ||= data?.fresh;
      return;
    }
    const card = id ?? (stepKey ? stepWorkspaceFileNodeId(stepKey, path) : undefined);
    byPath.set(path, {
      ids: card ? [card] : [],
      modifiedAt: inventory.get(path)?.modifiedAt ?? data?.updatedAt,
      fresh: data?.fresh,
      archived: data?.archived,
      pinned: data?.pinned,
      target: {
        path: data?.path ?? path, title: data?.title || fileName(path), card, stepKey, text: data?.text || folderOf(path),
        ...(data && !data.readOnly ? { byline: bylineText(data) } : {}),
      },
    });
  };

  const pictured = new Set(entry.items.filter((item) => item.type === 'file')
    .map((item) => normalizeWorkspaceFilePath((item.data as FileCardData).path)));
  for (const item of entry.items) {
    if (item.type === 'file') {
      const data = item.data as FileCardData;
      const path = normalizeWorkspaceFilePath(data.path);
      if (isMadeFile(item)) {
        const folder = EVIDENCE.exec(path)?.[1];
        if (folder && (/^readme\.md$/i.test(fileName(path)) || details.has(path))) evidence.add(folder);
        addFile(path, data, item.id);
      }
    } else if (item.type === 'commit') {
      const commit = parseCommitNodeId(item.id);
      if (!commit) continue;
      const key = `${commit.repo}:${commit.sha}`;
      const existing = commits.get(key);
      if (existing) {
        existing.targets[0]!.ids.push(item.id);
        continue;
      }
      const data = item.data as CommitData;
      const pushed = pushDate(entry.text ?? '', commit.sha);
      const row: MadeRow = {
        id: item.id, kind: 'Commit', name: `${data.sha} ${data.subject}`,
        meta: displayMeta(commit.repo, pushed ? `pushed ${dateTogether(pushed)}` : displayDay(data.at)),
        targets: [{ ids: [item.id], target: { path: `${commit.repo} · ${data.sha}`, title: data.subject, card: item.id, commit } }],
        author: data.author,
        pictures: data.pictures?.filter((picture) => {
          const path = normalizeWorkspaceFilePath(picture.path);
          if (pictured.has(path)) return false;
          pictured.add(path);
          return true;
        }),
        fresh: data.fresh,
      };
      commits.set(key, row);
      rows.push(row);
    }
  }

  const reviews = new Map<string, string[]>();
  for (const folder of evidence) {
    const results: string[] = [];
    for (const path of new Set([...inventory.keys(), ...byPath.keys()])) {
      if (folderOf(path) !== folder) continue;
      const name = fileName(path);
      if (/^readme\.md$/i.test(name) || isReview(name)) addFile(path);
      if (isReview(name)) results.push(path);
    }
    if (results.length) reviews.set(folder, results.sort((a, b) => a.localeCompare(b, 'en', { numeric: true })));
  }

  const packets: MadeRow[] = [];
  const evidenceRows: MadeRow[] = [];
  const other: MadeRow[] = [];
  // A Packet annotation also works when its file sits outside the packets folder.
  const packetPaths = new Set(Array.from((entry.text ?? '').matchAll(/\bPacket:\s*(?:\x60([^\x60]+)\x60|\[[^\]]+\]\(([^)]+)\)|([^\s,;]+))/gi),
    (match) => normalizeWorkspaceFilePath((match[1] ?? match[2] ?? match[3]!).replace(/[.,;]+$/, ''))));
  const leftovers = entry.label && leftoverHeading(entry.label, markdown);
  const linkedFineTuning = leftovers ? byPath.get(FINE_TUNING) : undefined;
  for (const [path, target] of byPath) {
    if (leftovers && path === FINE_TUNING) continue;
    const folder = folderOf(path);
    if (reviews.get(folder)?.includes(path)) continue;
    const kind = path.startsWith('design/packets/') || packetPaths.has(path) ? 'Packet'
      : EVIDENCE.test(path) ? 'Evidence'
      : path.startsWith('design/mocks/') && /\.html?$/i.test(path) ? 'Mock' : 'Document';
    const row: MadeRow = {
      id: path, kind, name: target.target.title,
      meta: displayMeta(folder || 'Workspace root', displayDay(target.modifiedAt)),
      modifiedAt: target.modifiedAt, targets: [target], fresh: target.fresh, archived: target.archived, pinned: target.pinned,
    };
    (kind === 'Packet' ? packets : kind === 'Evidence' ? evidenceRows : other).push(row);
  }
  rows.push(...packets, ...evidenceRows);
  for (const [folder, paths] of reviews) {
    const targets = paths.map((path) => byPath.get(path)!);
    const latest = targets.map((target) => target.modifiedAt ?? '').sort().at(-1);
    rows.push({
      id: folder, kind: 'Reviews', name: 'Reviews',
      meta: displayMeta(folder, displayDay(latest)), targets, fresh: targets.some((target) => target.fresh),
    });
  }
  rows.push(...other);
  if (leftovers) {
    const name = `${entry.label} leftovers`;
    const card = linkedFineTuning?.target.card ?? (stepKey ? stepWorkspaceFileNodeId(stepKey, FINE_TUNING) : undefined);
    rows.push({
      id: FINE_TUNING, kind: 'Left for later', name, meta: displayMeta('design/plans', dateTogether(leftovers.date)),
      targets: [{ ids: linkedFineTuning?.ids ?? (card ? [card] : []), target: { path: FINE_TUNING, title: name, heading: leftovers.title, card, stepKey } }],
    });
  }
  return rows;
}
