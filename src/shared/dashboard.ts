/**
 * @module shared/dashboard
 * What the server and the screens exchange about dashboards. No vendor is named here or anywhere in the code: a vendor is a
 * description (`Vendor`) in a JSON file, so adding one means adding a file.
 */

/** The hours a dashboard can look back. */
export const DASHBOARD_RANGES = [3, 24, 168] as const;
export type DashboardRange = (typeof DASHBOARD_RANGES)[number];

/** Something the person fills in when they connect, such as an account id. */
export interface VendorField {
  id: string;
  label: string;
  help?: string;
  /** `number` when the vendor wants a number and not text. */
  as?: 'text' | 'number';
}

export interface VendorSignIn {
  /** `none`: the vendor needs no key. `bearer`: `Authorization: Bearer <key>`. `header`: the key goes in the named header. */
  kind: 'none' | 'bearer' | 'header';
  header?: string;
  /** What the vendor calls it, such as "API token". */
  label?: string;
  help?: string;
  /** Where the person makes a key. */
  createUrl?: string;
  /** The connection also works without a key. */
  optional?: boolean;
}

/** How a widget's query is written: an address path, GraphQL, or another language sent as text. */
export type QueryLanguage = 'path' | 'graphql' | 'text';

/** What the widget looks like. `value` and `label` name columns of `WidgetShape`. A `formula` replaces `value`. */
export interface WidgetDrawing {
  kind: 'number' | 'line' | 'bars' | 'table' | 'code';
  label?: string;
  value?: string;
  /** Arithmetic on column names, such as `hits / requests * 100`. Never run as JavaScript. */
  formula?: string;
  unit?: string;
  /**
   * For `code`: the body of a JavaScript function that gets `rows`, `width`, `height` and `colors`, and returns SVG text. It runs
   * in a worker without network or page, and the SVG is shown as a picture, so nothing in it runs either.
   */
  code?: string;
}

/** Which parts of the vendor's answer the widget uses. Paths are names and positions with dots between: `data.items.0.name`. */
export interface WidgetShape {
  /** Where the list of rows is. Empty: the whole answer. Something that is not a list counts as one row. */
  rows: string;
  /** Column name to its path inside a row. */
  columns: Record<string, string>;
}

/** What a widget file holds, without its id. It never names a person's connection or key. */
export interface WidgetContent {
  title: string;
  /** What the number means and when it is good or bad, for the person and for an agent that decides something with it. */
  about?: string;
  vendor: string;
  query: string;
  everyMinutes: number;
  shape: WidgetShape;
  draw: WidgetDrawing;
}

export interface Widget extends WidgetContent {
  id: string;
}

export interface WidgetStarter extends Omit<WidgetContent, 'vendor'> {
  id: string;
  description: string;
}

/** A vendor as the screens see it. */
export interface Vendor {
  id: string;
  name: string;
  description: string;
  /** Came with the app. Others were added on this computer. */
  builtIn: boolean;
  /** Where its API is. More than one: the person picks, such as a region. None: the person types it. */
  addresses: { id: string; label: string; origin: string }[];
  fields: VendorField[];
  signIn: VendorSignIn;
  language: QueryLanguage;
  /** Its queries can only read, so the person may let agents write them. */
  agentsMayRead: boolean;
  starters: WidgetStarter[];
  /** Changes whenever the description does. A connection only works with the description it was made for. */
  digest: string;
}

/** A person's connection, on this computer. The key itself never leaves the server. */
export interface Connection {
  id: string;
  vendor: string;
  name: string;
  origin: string;
  fields: Record<string, string>;
  key: { from: 'none' } | { from: 'saved' } | { from: 'env'; name: string };
  /** The person said this address may be on their own computer or network. */
  allowPrivate: boolean;
  /** The vendor's description changed or is gone, so the person must connect again before the key is used. */
  outdated: boolean;
}

/** What the person fills in to connect. */
export interface ConnectionInput {
  /** Set to change a connection. Without a new `key` it keeps the old one, unless the address changes. */
  id?: string;
  vendor: string;
  name: string;
  origin: string;
  fields: Record<string, string>;
  key?: { from: 'none' } | { from: 'saved'; value: string } | { from: 'env'; name: string };
  allowPrivate?: boolean;
  /** Tried instead of the vendor's own test query. For an address the person typed, where only they know what answers. */
  test?: string;
}

export type Cell = string | number | boolean | null;
export type WidgetRow = Record<string, Cell>;

export type DashboardProblem =
  /** The widget file cannot be used. */
  | 'invalid'
  /** No such vendor on this computer. */
  | 'no-vendor'
  /** The person has no connection to the vendor, or it is outdated. */
  | 'not-connected'
  /** The person has not allowed this query with this connection. */
  | 'not-allowed'
  /** The vendor refused the key. */
  | 'key-refused'
  /** Too many requests. `retryAt` says when it is tried again. */
  | 'limited'
  /** The address may not be used: it is on the person's own network, or not the vendor's. */
  | 'address-blocked'
  | 'unreachable'
  /** The vendor answered with an error. */
  | 'vendor-error';

/** One widget's answer. With a problem, `rows` still holds the last good answer when there is one; `at` says how old it is. */
export interface WidgetResult {
  rows: WidgetRow[] | null;
  /** When `rows` came from the vendor. */
  at: string | null;
  /** The answer had more rows than are shown. */
  cut?: boolean;
  problem?: { kind: DashboardProblem; message: string; retryAt?: string };
}

/** A widget with what this person still has to do for it. */
export interface WidgetView {
  widget: Widget;
  /** Send this back when allowing, so that what is allowed is what was shown. */
  digest: string;
  allowed: boolean;
  /** The connection it is allowed with, or the only one there is. */
  connection: string | null;
}

export interface DashboardView {
  widgets: WidgetView[];
  /** Ids of the connections that the agents in this workspace may read with. */
  agents: string[];
  /** Files that could not be read, so that one broken file does not hide the rest. */
  broken: { file: string; message: string }[];
}

/** An answer to a test or a preview: a little of the raw answer too, to pick columns from. */
export interface QueryPreview extends WidgetResult {
  sample: string | null;
}
