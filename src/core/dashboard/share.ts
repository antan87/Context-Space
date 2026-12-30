/**
 * @module core/dashboard/share
 * A dashboard as a file that someone else can open, and the examples that come with the app, which are such files too. A file holds
 * what the widgets ask and how they are drawn. It never holds a connection, a key, a permission or a number that was read.
 */
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { WIDGET_SIZES, type BoardExample, type BoardFile } from '../../shared/dashboard.js';
import { resolveResourcePath } from '../../utils/resources.js';
import { listJson, readJsonFile, widgetSchema, type VendorDescription } from './vendors.js';

const moduleDir = path.dirname(fileURLToPath(import.meta.url));

export const boardNameSchema = z.string().trim().min(1, 'give it a name').max(80);
/** What the import accepts, written the way a file is saved. A larger one could be made but not opened. */
export const MAX_BOARD_FILE = 1024 * 1024;

const fileSchema = z.strictObject({
  dashboard: z.literal(1),
  name: boardNameSchema,
  about: z.string().trim().min(1).max(300).optional(),
  widgets: z.array(widgetSchema.extend({ size: z.enum(WIDGET_SIZES) })).min(1, 'there is no widget in it').max(100),
  /** Checked one by one with the rules for a vendor from someone else. */
  vendors: z.array(z.unknown()).max(10),
});

export function readBoardFile(value: unknown): BoardFile {
  const version = (value as { dashboard?: unknown } | null)?.dashboard;
  if (typeof version !== 'number') throw new Error('That is not a dashboard file.');
  if (version > 1) throw new Error('That file was made with a newer version of the app. Update first.');
  return fileSchema.parse(value);
}

/**
 * A vendor's description for or from someone else. Its links and advice about keys are left out, because a person would trust them as
 * the app's own. So are its ready-made widgets, because those run without a further question.
 */
export function plainDescription(description: unknown): unknown {
  if (!description || typeof description !== 'object') return description;
  const { signIn, foundBy: _foundBy, ...rest } = description as Partial<VendorDescription>;
  const { createUrl: _createUrl, help: _help, ...plain } = signIn && typeof signIn === 'object' ? signIn : {};
  return { ...rest, ...(signIn === undefined ? {} : { signIn: plain }), starters: [] };
}

/** The examples that come with the app, by the name of their file. */
export async function loadExamples(): Promise<(BoardExample & { file: BoardFile })[]> {
  const folder = await resolveResourcePath(moduleDir, 'dashboards');
  if (!folder) return [];
  return Promise.all((await listJson(folder)).map(async (name) => {
    const file = readBoardFile(await readJsonFile(path.join(folder, name)));
    return { id: name.slice(0, -'.json'.length), name: file.name, about: file.about ?? '', vendors: [...new Set(file.widgets.map((w) => w.vendor))], widgets: file.widgets.map((w) => w.title), file };
  }));
}
