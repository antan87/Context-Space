/**
 * @module core/dashboard/suggest
 * A first guess at how to draw a vendor's answer, so that an agent or a person can confirm instead of start from nothing. It looks
 * only at the shape of the answer, so it can pick a number that does not matter. Nothing is ever saved from a guess alone.
 */
import type { Suggestion } from '../../shared/dashboard.js';

const TIME = /^\d{4}-\d\d-\d\d(T|$)/;
const NOT_A_VALUE = /(^|[._])(id|number|version|port|status_code)$/i;
const LIKELY = /count|total|sum|visits|requests|sales|amount|value|average|duration/i;
const NOT_A_NAME = /url|node_id|sha|avatar/i;
const NAME = /name|title|label|login/i;
const MAX_DEPTH = 8;

type Leaves = Record<string, string | number | boolean | null>;

function leaves(value: unknown, at = '', found: Leaves = {}, depth = 0): Leaves {
  if (!value || typeof value !== 'object' || Array.isArray(value) || depth > MAX_DEPTH) return found;
  for (const [key, inner] of Object.entries(value)) {
    // A path is split at its dots, so a name with a dot cannot be reached.
    if (key.includes('.')) continue;
    const here = at ? `${at}.${key}` : key;
    if (inner && typeof inner === 'object') leaves(inner, here, found, depth + 1);
    else found[here] = inner as string | number | boolean | null;
  }
  return found;
}

function lists(value: unknown, at = '', found: { at: string; rows: unknown[] }[] = [], depth = 0): { at: string; rows: unknown[] }[] {
  if (!value || typeof value !== 'object' || depth > MAX_DEPTH) return found;
  const inside = (key: string) => (at ? `${at}.${key}` : key);
  if (Array.isArray(value)) {
    if (value.length > 1 && value.every((row) => row && typeof row === 'object' && !Array.isArray(row))) found.push({ at, rows: value });
    lists(value[0], inside('0'), found, depth + 1);
  } else for (const [key, inner] of Object.entries(value)) if (!key.includes('.')) lists(inner, inside(key), found, depth + 1);
  return found;
}

/** Column names from the end of each path: `sum.requests` becomes `requests`, and a second one `sum_requests`. */
function columnsFor(paths: string[]): Record<string, string> {
  const columns: Record<string, string> = {};
  for (const path of paths) {
    const clean = (text: string) => text.replace(/[^A-Za-z0-9_]/g, '_').replace(/^(?=\d)/, '_').slice(0, 40);
    const short = clean(path.split('.').at(-1)!), long = clean(path);
    const name = Object.hasOwn(columns, short) ? long : short;
    if (name && !Object.hasOwn(columns, name)) columns[name] = path;
  }
  return columns;
}

export function suggestShape(data: unknown): Suggestion | undefined {
  const [best] = lists(data).sort((a, b) => a.at.split('.').length - b.at.split('.').length || b.rows.length - a.rows.length);
  const rows = (best?.rows ?? [data]).slice(0, 50).map((row) => leaves(row));
  const paths = Object.keys(rows[0] ?? {});
  const all = (path: string) => rows.map((row) => row[path]);
  const first = (test: RegExp) => (a: string, b: string) => Number(test.test(b)) - Number(test.test(a));
  const numbers = paths.filter((path) => !NOT_A_VALUE.test(path) && all(path).every((value) => value === null || value === undefined || typeof value === 'number') && all(path).some((value) => typeof value === 'number')).sort(first(LIKELY));
  const times = paths.filter((path) => all(path).every((value) => typeof value === 'string' && TIME.test(value)));
  const names = paths.filter((path) => !NOT_A_NAME.test(path) && !times.includes(path) && all(path).every((value) => typeof value === 'string' && value.length < 80) && new Set(all(path)).size > 1).sort(first(NAME));

  const make = (used: string[], draw: (name: (path: string) => string) => Suggestion['draw'], others: string[] = []): Suggestion => {
    const columns = columnsFor([...used, ...others]);
    const name = (path: string) => Object.keys(columns).find((key) => columns[key] === path)!;
    const otherValues = others.map(name).filter(Boolean);
    return { rows: best?.at ?? '', columns, draw: draw(name), ...(otherValues.length ? { otherValues } : {}) };
  };
  const value = numbers[0], others = numbers.slice(1, 5);
  if (!best) return value ? make([value], (name) => ({ kind: 'number', value: name(value) }), others) : undefined;
  if (value && times[0]) return make([times[0], value], (name) => ({ kind: 'line', label: name(times[0]!), value: name(value) }), others);
  if (value && names[0]) return make([names[0], value], (name) => ({ kind: 'bars', label: name(names[0]!), value: name(value) }), others);
  const shown = [...names.slice(0, 3), ...times.slice(0, 1), ...numbers.slice(0, 2)];
  return shown.length ? make(shown, () => ({ kind: 'table' })) : undefined;
}
