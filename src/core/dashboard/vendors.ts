/**
 * @module core/dashboard/vendors
 * Vendors are descriptions in JSON files: the ones that come with the app in `resources/vendors`, and the person's own in
 * `dashboard/vendors` in the ContextSpace home. Nothing in a description is ever run.
 */
import { createHash } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { VENDOR_ICONS, type Vendor } from '../../shared/dashboard.js';
import { atomicWriteJson, readRegularFile } from '../../utils/fs-safety.js';
import { resolveResourcePath } from '../../utils/resources.js';

const moduleDir = path.dirname(fileURLToPath(import.meta.url));
export const MAX_FILE = 128 * 1024;

export const idSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/, 'use small letters, digits and dashes');
const columnName = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,39}$/, 'use letters, digits and _');
const words = (max: number) => z.string().trim().min(1).max(max);

const widgetFields = {
  title: words(120),
  about: words(500).optional(),
  query: words(20_000),
  everyMinutes: z.number().int().min(1).max(1440),
  shape: z.strictObject({
    rows: z.string().max(300),
    columns: z.record(columnName, z.string().max(300)).refine((c) => Object.keys(c).length >= 1 && Object.keys(c).length <= 20, 'name 1 to 20 columns'),
  }),
  draw: z.strictObject({
    kind: z.enum(['number', 'line', 'bars', 'table', 'code']),
    label: columnName.optional(),
    value: columnName.optional(),
    formula: words(500).optional(),
    unit: z.string().max(20).optional(),
    good: z.enum(['high', 'low']).optional(),
    code: words(20_000).optional(),
  }),
};
export const widgetSchema = z.strictObject({ ...widgetFields, vendor: idSchema });

const origin = z.string().refine((value) => cleanOrigin(value) === value, 'use only the start of the address, such as https://api.example.com');

const vendorSchema = z.strictObject({
  id: idSchema,
  name: words(60),
  description: words(200),
  icon: z.enum(VENDOR_ICONS).optional(),
  addresses: z.array(z.strictObject({ id: idSchema, label: words(60), origin })).max(20),
  fields: z.array(z.strictObject({
    id: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/).refine((id) => !RANGE_WORDS.includes(id), 'that name is taken'),
    label: words(60),
    help: words(300).optional(),
    as: z.enum(['text', 'number']).optional(),
  })).max(10),
  signIn: z.strictObject({
    kind: z.enum(['none', 'bearer', 'header']),
    header: z.string().regex(/^[A-Za-z0-9-]{1,60}$/).refine((h) => !['host', 'content-length', 'connection', 'transfer-encoding'].includes(h.toLowerCase()), 'that header cannot hold a key').optional(),
    label: words(60).optional(),
    help: words(400).optional(),
    createUrl: z.string().startsWith('https://').max(1000).optional(),
    optional: z.boolean().optional(),
  }).refine((s) => s.kind !== 'header' || s.header, 'name the header that holds the key'),
  language: z.enum(['path', 'graphql', 'text']),
  /** Where a GraphQL or text query is posted, and the body. `{"$":"query"}` and the like are filled in as whole values. */
  request: z.strictObject({ path: z.string().regex(/^\/(?!\/)/).max(500), body: z.record(z.string(), z.unknown()) }).optional(),
  /** For `text`: the vendor's language can only read. Without it no agent may write queries, because nobody checks them. */
  readsOnly: z.boolean().optional(),
  /** Where the answer lists errors although the request itself went well, as GraphQL does. */
  errorsAt: z.string().max(200).optional(),
  /** How a project shows that it uses this vendor: a file in its main folder, or the host of its Git address with the fields in the path. */
  foundBy: z.strictObject({
    files: z.array(z.string().regex(/^[A-Za-z0-9._-]{1,80}$/)).max(10).optional(),
    git: z.strictObject({ host: z.string().regex(/^[a-z0-9.-]{1,100}$/), path: z.array(z.string()).min(1).max(5) }).optional(),
  }).optional(),
  /** Run when the person connects. */
  test: words(5000),
  starters: z.array(z.strictObject({ ...widgetFields, id: idSchema, description: words(200) })).max(30),
}).refine((v) => (v.language === 'path') === !v.request, 'a path query has no "request"; the other languages need one');

const RANGE_WORDS = ['since', 'until', 'since_ms', 'until_ms'];

export type VendorDescription = z.infer<typeof vendorSchema>;
export interface LoadedVendor { description: VendorDescription; view: Vendor }

/** `https://host:port` and nothing after it, or null. */
export function cleanOrigin(value: string): string | null {
  try {
    const url = new URL(value.trim());
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return null;
    if (url.search || url.hash || url.pathname !== '/') return null;
    return url.origin;
  } catch { return null; }
}

export const sha256 = (value: unknown): string => createHash('sha256').update(JSON.stringify(value)).digest('hex');

export function whatIsWrong(error: unknown): string {
  if (error instanceof z.ZodError) return error.issues.slice(0, 3).map((issue) => `${issue.path.join('.') || 'file'}: ${issue.message}`).join('; ');
  return error instanceof Error ? error.message : String(error);
}

/**
 * Changes when a request would go elsewhere or be made in another way, so that a key and a permission end then. A new ready-made widget,
 * a better text or another way to find the vendor changes nothing about that, and an update of the app may bring those.
 */
function requestDigest({ id, addresses, fields, signIn, language, request, readsOnly, errorsAt }: VendorDescription): string {
  return sha256([id, addresses.map((a) => a.origin), fields.map((f) => [f.id, f.as ?? 'text']), signIn.kind, signIn.header ?? null, language, request ?? null, readsOnly ?? false, errorsAt ?? null]);
}

export function readVendor(value: unknown, builtIn: boolean): LoadedVendor {
  const description = vendorSchema.parse(value);
  if (!builtIn && description.addresses.some((a) => a.origin.startsWith('http://'))) throw new Error('addresses: use https://');
  const problem = queryProblem(description, description.test);
  if (problem) throw new Error(`test: ${problem}`);
  const hidden = requestProblem(description);
  if (hidden) throw new Error(`request: ${hidden}`);
  const { id, name, description: about, icon, addresses, fields, signIn, language, starters } = description;
  return { description, view: { id, name, description: about, ...(icon ? { icon } : {}), builtIn, addresses, fields, signIn, language, agentsMayRead: language !== 'text' || description.readsOnly === true, starters, digest: requestDigest(description) } };
}

/** How large a value is once saved. A file above the limit of `readJsonFile` could be written but never read again. */
export const savedSize = (value: unknown): number => Buffer.byteLength(`${JSON.stringify(value, null, 2)}\n`);

export async function readJsonFile(file: string, limit = MAX_FILE): Promise<unknown> {
  const read = await readRegularFile(file);
  if (!read) return undefined;
  if (read.bytes.length > limit) throw new Error('the file is too large');
  return JSON.parse(read.bytes.toString('utf8'));
}

export async function listJson(folder: string): Promise<string[]> {
  try { return (await fs.readdir(folder)).filter((name) => name.endsWith('.json')).sort(); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error; }
}

/** All vendors. The person's own file cannot take the name of one that came with the app: a key could then go elsewhere. */
export async function loadVendors(ownFolder: string): Promise<{ vendors: Map<string, LoadedVendor>; broken: { file: string; message: string }[] }> {
  const vendors = new Map<string, LoadedVendor>();
  const broken: { file: string; message: string }[] = [];
  const shipped = await resolveResourcePath(moduleDir, 'vendors');
  for (const [folder, builtIn] of [[shipped, true], [ownFolder, false]] as const) {
    if (!folder) continue;
    for (const name of await listJson(folder)) {
      const file = path.join(folder, name);
      try {
        const vendor = readVendor(await readJsonFile(file), builtIn);
        if (`${vendor.view.id}.json` !== name) throw new Error(`the file must be called ${vendor.view.id}.json`);
        if (vendors.has(vendor.view.id)) throw new Error(`"${vendor.view.id}" is already the name of a vendor that comes with the app`);
        vendors.set(vendor.view.id, vendor);
      } catch (error) { broken.push({ file, message: whatIsWrong(error) }); }
    }
  }
  return { vendors, broken };
}

export async function writeVendor(ownFolder: string, value: unknown): Promise<LoadedVendor> {
  const vendor = readVendor(value, false);
  const existing = (await loadVendors(ownFolder)).vendors.get(vendor.view.id);
  if (existing?.view.builtIn) throw new Error(`"${vendor.view.id}" is already the name of a vendor that comes with the app`);
  if (savedSize(vendor.description) > MAX_FILE) throw new Error('the description is too large');
  await atomicWriteJson(path.join(ownFolder, `${vendor.view.id}.json`), vendor.description);
  return vendor;
}

/** Why a query may not be sent, or null. Widgets only read. */
export function queryProblem(vendor: VendorDescription, query: string): string | null {
  if (vendor.language === 'path') {
    if (!/^\/(?!\/)/.test(query) || /[\\\s#]/.test(query)) return 'Start the address path with one /, without spaces or #.';
    return null;
  }
  if (vendor.language === 'graphql') return graphqlProblem(query);
  return null;
}

/** Why the fixed part of a request may not be sent, or null. It goes along with every query, so a change to something must not hide there. */
function requestProblem({ language, request }: VendorDescription): string | null {
  if (!request) return null;
  // Some GraphQL servers also take the query from the address, or by the name of one they already know.
  if (new URL(request.path, 'https://vendor.invalid').searchParams.has('query')) return 'Write the query in the body and not in the path.';
  if (language === 'graphql') {
    const other = Object.keys(request.body).find((name) => !['query', 'variables', 'operationName'].includes(name));
    if (other !== undefined) return `The body of a GraphQL request has no "${other}".`;
  }
  return typeof request.body.query === 'string' ? graphqlProblem(request.body.query) : null;
}

/** Lets only `query` and `fragment` through. Words inside text and comments do not count, nor does anything between brackets. */
function graphqlProblem(query: string): string | null {
  const bare = query.replace(/"""(?:\\"""|[\s\S])*?"""|"(?:\\.|[^"\\\n\r])*"|#[^\n\r]*/g, ' ');
  if (!bare.trim()) return 'Write a query.';
  if (bare.includes('"')) return 'A text in the query is not closed.';
  let depth = 0;
  let expectsStart = true;
  for (const [token] of bare.matchAll(/[A-Za-z_]\w*|[{}()[\]]/g)) {
    if (depth === 0 && expectsStart) {
      if (token !== '{' && token !== 'query' && token !== 'fragment') return 'Only queries that read are allowed.';
      expectsStart = false;
    }
    if ('{(['.includes(token)) depth += 1;
    else if ('})]'.includes(token)) {
      depth -= 1;
      if (depth < 0) return 'The brackets in the query do not match.';
      if (depth === 0 && token === '}') expectsStart = true;
    }
  }
  return depth || !expectsStart ? 'The brackets in the query do not match.' : null;
}

export interface QueryRange { since: Date; until: Date }

/** The request for one query. What the person filled in goes in as whole values, so it cannot change the query around it. */
export function buildRequest(vendor: VendorDescription, query: string, fields: Record<string, string>, range: QueryRange): { path: string; body?: string } {
  const times: Record<string, string> = {
    since: range.since.toISOString(), until: range.until.toISOString(),
    since_ms: String(range.since.getTime()), until_ms: String(range.until.getTime()),
  };
  const known = (names: Record<string, string>, text: string, encode: (value: string) => string) =>
    text.replace(/\$([a-z][a-z0-9_]*)/g, (all, name: string) => (Object.hasOwn(names, name) ? encode(names[name]!) : all));
  if (vendor.language === 'path') return { path: known({ ...fields, ...times }, query, encodeURIComponent) };
  const sent = vendor.language === 'text' ? known(times, query, (value) => value) : query;
  const fill = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(fill);
    if (!value || typeof value !== 'object') return value;
    const { $: word, id } = value as { $?: unknown; id?: unknown };
    if (word === 'query') return sent;
    if (typeof word === 'string' && Object.hasOwn(times, word)) return word.endsWith('_ms') ? Number(times[word]) : times[word];
    if (word === 'field' && typeof id === 'string') {
      const given = fields[id] ?? '';
      return vendor.fields.find((field) => field.id === id)?.as === 'number' ? Number(given) : given;
    }
    return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, fill(inner)]));
  };
  return { path: vendor.request!.path, body: JSON.stringify(fill(vendor.request!.body)) };
}
