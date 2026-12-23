/**
 * @module agent/conversation-changes
 * What changed between two copies of a chat, so a long one is sent whole once and then only grows. The server works out
 * the changes and the screen applies them; both use this file, so they agree on the result.
 *
 * It knows nothing about chats: it compares plain JSON. A new field in the snapshot needs no change here.
 */

/** In a reader's `Accept` header: after the whole chat, send lists of {@link Change}s. */
export const CHAT_CHANGES = 'profile=chat-changes';

type Path = (string | number)[];

/** One change to the value at `at`; an empty path is the whole copy. */
export type Change =
  | { at: Path; set: unknown }
  /** Text written after the text that is there. */
  | { at: Path; add: string }
  /** A field that is no longer there. */
  | { at: Path; drop: string }
  /** Items of a list replaced: where, how many go, and what comes instead. */
  | { at: Path; splice: [start: number, removed: number, items: unknown[]] };

type Fields = Record<string, unknown>;
const isFields = (value: unknown): value is Fields => typeof value === 'object' && value !== null && !Array.isArray(value);
/** JSON leaves out fields that are undefined, so they count as absent. */
const fieldsOf = (value: Fields) => Object.keys(value).filter((key) => value[key] !== undefined);

function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((item, index) => same(item, b[index]));
  if (!isFields(a) || !isFields(b)) return false;
  const keys = fieldsOf(a);
  return keys.length === fieldsOf(b).length && keys.every((key) => same(a[key], b[key]));
}

function compareLists(before: unknown[], now: unknown[], at: Path, changes: Change[]): void {
  const shorter = Math.min(before.length, now.length);
  let start = 0;
  while (start < shorter && same(before[start], now[start])) start++;
  let end = 0;
  while (end < shorter - start && same(before[before.length - 1 - end], now[now.length - 1 - end])) end++;
  // What is left differs. Items at the same place are the same item with something new in it, such as the words of a
  // reply; the rest came or went.
  const paired = shorter - start - end;
  for (let index = start; index < start + paired; index++) compare(before[index], now[index], [...at, index], changes);
  const from = start + paired;
  const removed = before.length - end - from;
  const items = now.slice(from, now.length - end);
  if (removed || items.length) changes.push({ at, splice: [from, removed, items] });
}

function compare(before: unknown, now: unknown, at: Path, changes: Change[]): void {
  if (same(before, now)) return;
  if (typeof before === 'string' && typeof now === 'string' && before && now.startsWith(before)) {
    changes.push({ at, add: now.slice(before.length) });
  } else if (Array.isArray(before) && Array.isArray(now)) {
    compareLists(before, now, at, changes);
  } else if (isFields(before) && isFields(now)) {
    for (const key of fieldsOf(before)) if (now[key] === undefined) changes.push({ at, drop: key });
    for (const key of fieldsOf(now)) {
      if (before[key] === undefined) changes.push({ at: [...at, key], set: now[key] });
      else compare(before[key], now[key], [...at, key], changes);
    }
  } else {
    changes.push({ at, set: now });
  }
}

/** The changes that turn `before` into `now`, in the order to apply them; none when both say the same. */
export function changesBetween(before: unknown, now: unknown): Change[] {
  const changes: Change[] = [];
  compare(before, now, [], changes);
  return changes;
}

function changeAt(value: unknown, path: Path, edit: (value: unknown) => unknown): unknown {
  const [step, ...rest] = path;
  if (step === undefined) return edit(value);
  if (Array.isArray(value) && typeof step === 'number' && step < value.length) {
    const copy = [...value];
    copy[step] = changeAt(value[step], rest, edit);
    return copy;
  }
  if (isFields(value) && typeof step === 'string') return { ...value, [step]: changeAt(value[step], rest, edit) };
  throw new Error('This change does not fit the chat it was sent for.');
}

/**
 * A new copy with the changes made. Everything they do not touch is the same object as before, so a screen can tell
 * which messages to draw again. Throws when a change does not fit.
 */
export function applyChanges<T>(before: T, changes: readonly Change[]): T {
  return changes.reduce<unknown>((copy, change) => changeAt(copy, change.at, (value) => {
    if ('set' in change) return change.set;
    if ('add' in change && typeof value === 'string') return value + change.add;
    if ('drop' in change && isFields(value)) return Object.fromEntries(Object.entries(value).filter(([key]) => key !== change.drop));
    if ('splice' in change && Array.isArray(value) && change.splice[0] + change.splice[1] <= value.length) {
      const [start, removed, items] = change.splice;
      return [...value.slice(0, start), ...items, ...value.slice(start + removed)];
    }
    throw new Error('This change does not fit the chat it was sent for.');
  }), before) as T;
}
