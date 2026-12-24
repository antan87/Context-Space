/**
 * Shared wording for who wrote or edited an artifact across all surfaces
 * (Artifacts cards, Artifacts Reader, Board Artifacts card, Board Reader, Jump to).
 */
import { agoText } from '../plan/whatsNew.js';
import { HARNESSES_IN_ORDER } from '../../harnesses/catalogue.js';

const CANONICAL_DISPLAY = new Map<string, string>([
  ['user', 'you'],
  ['agent', 'the AI'],
  ['ai', 'the AI'],
  ...HARNESSES_IN_ORDER.map(({ id, name }) => [id, name] as [string, string]),
  ['contextspace', 'ContextSpace'],
  ['gemini', 'Gemini'],
]);

/** Normalizes an actor identifier to its natural phrase body (`you`, `Claude`, `Codex`, `the AI`, `Jonas Lind`). */
export function artifactActorName(raw: string | undefined): string | undefined {
  const trimmed = raw?.trim();
  if (!trimmed) return undefined;
  const known = CANONICAL_DISPLAY.get(trimmed.toLowerCase());
  if (known) return known;
  if (/^[a-z0-9._-]+$/.test(trimmed)) {
    return trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
  }
  return trimmed;
}

/** `"By you"`, `"By Claude"`, `"By Codex"`, `"By ContextSpace"`, or `undefined` when genuinely unknown. */
export function artifactAuthorLabel(author: string | undefined): string | undefined {
  const name = artifactActorName(author);
  return name ? `By ${name}` : undefined;
}

/** Short calendar date for the reader metadata line, e.g. `"Dec 4"` (or `"Dec 4, 2025"` in another year). */
export function artifactShortCalendarDate(iso: string | undefined, now: Date = new Date()): string {
  const ms = iso ? Date.parse(iso) : NaN;
  if (!Number.isFinite(ms) || ms <= 0) return '';
  const date = new Date(ms);
  const sameYear = date.getFullYear() === now.getFullYear();
  return date.toLocaleDateString('en-US', sameYear
    ? { month: 'short', day: 'numeric' }
    : { month: 'short', day: 'numeric', year: 'numeric' });
}

/** Full local date + time tooltip for `<time title={...}>`. */
export function artifactFullCalendarDate(iso: string | undefined): string {
  const ms = iso ? Date.parse(iso) : NaN;
  if (!Number.isFinite(ms) || ms <= 0) return '';
  return new Date(ms).toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function sameActor(a: string | undefined, b: string | undefined): boolean {
  const left = artifactActorName(a);
  const right = artifactActorName(b);
  return Boolean(left && right && left.toLowerCase() === right.toLowerCase());
}

/**
 * Natural edit label shared across cards, Board rows, and readers:
 * - `"edited 2 days ago"`
 * - `"edited 2 days ago (Dec 4)"` (when `includeDate` is true)
 * - `"edited by you 10 min ago"` (when `updatedBy` differs from `author`)
 * - `"Edited 2 days ago (Dec 4)"` (when `capitalize` is true, e.g. starting a reader line without a known author)
 */
export function artifactEditedLabel(options: {
  modifiedAt?: string;
  updatedBy?: string;
  author?: string;
  now?: Date;
  includeDate?: boolean;
  capitalize?: boolean;
}): string {
  const now = options.now ?? new Date();
  const age = options.modifiedAt ? agoText(options.modifiedAt, now) : '';
  const shortDate = options.includeDate ? artifactShortCalendarDate(options.modifiedAt, now) : '';
  const editor = options.updatedBy && !sameActor(options.updatedBy, options.author)
    ? artifactActorName(options.updatedBy)
    : undefined;

  let phrase: string;
  if (editor && age) {
    phrase = `edited by ${editor} ${age}`;
  } else if (editor) {
    phrase = `edited by ${editor}`;
  } else if (age) {
    phrase = `edited ${age}`;
  } else {
    return '';
  }

  if (shortDate && age) {
    phrase = `${phrase} (${shortDate})`;
  }
  return options.capitalize ? phrase.charAt(0).toUpperCase() + phrase.slice(1) : phrase;
}

/** Searchable author tokens so typing `"claude"`, `"you"`, `"codex"` or `"by claude"` matches artifacts. */
export function artifactAuthorSearchText(author: string | undefined, updatedBy?: string): string {
  const parts: string[] = [];
  for (const raw of [author, updatedBy]) {
    if (!raw?.trim()) continue;
    const lower = raw.trim().toLowerCase();
    parts.push(lower);
    const label = artifactAuthorLabel(raw);
    if (label) parts.push(label.toLowerCase());
    const name = artifactActorName(raw);
    if (name) parts.push(name.toLowerCase());
  }
  return parts.join(' ');
}
