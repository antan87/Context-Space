/**
 * Which files are only a part of something else: a picture on a page, the settings of an app, one of a folder of
 * screenshots. A list of what was made for the work shows the page, not its parts. They can always be asked for.
 */

import * as path from 'node:path';

import type { DocumentCatalogKind } from '../../shared/documents.js';

interface Listed {
  readonly path: string;
  readonly kind: DocumentCatalogKind;
}

/** So many pictures together are a series, such as the screenshots of one check. */
const SERIES = 3;
const MEDIA: ReadonlySet<DocumentCatalogKind> = new Set(['image', 'video']);
/** What a person reads or opens by itself, also inside an app. */
const OWN: ReadonlySet<DocumentCatalogKind> = new Set(['markdown', 'html', 'pdf', 'download']);

const folderOf = (file: string) => (file.includes('/') ? file.slice(0, file.lastIndexOf('/')) : '');
const inside = (file: string, folder: string) => file.startsWith(`${folder}/`);

/** The files that a page or a Markdown document shows or links to, as paths in the workspace. Addresses elsewhere are left out. */
export function referencesOf(document: string, kind: DocumentCatalogKind, content: string): string[] {
  const found = kind === 'html'
    ? [...content.matchAll(/(?:src|href|poster|content|data)\s*=\s*(?:"([^"]+)"|'([^']+)')|url\(\s*["']?([^"')]+)/gi)].map((match) => match[1] ?? match[2] ?? match[3] ?? '')
    : [...content.matchAll(/\]\(\s*<?([^)>\s]+)|^\s*\[[^\]]+\]:\s*<?([^>\s]+)|(?:src|href)\s*=\s*["']([^"']+)/gim)].map((match) => match[1] ?? match[2] ?? match[3] ?? '');
  return found.flatMap((address) => {
    const bare = address.trim().replace(/[?#].*$/, '');
    if (!bare || /^[a-z][a-z\d+.-]*:/i.test(bare) || bare.startsWith('//')) return [];
    let decoded: string;
    try { decoded = decodeURIComponent(bare); } catch { return []; }
    const file = path.posix.normalize(decoded.startsWith('/') ? decoded.slice(1) : path.posix.join(folderOf(document), decoded));
    return file.startsWith('..') ? [] : [file];
  });
}

/**
 * For each file that is a part, what it belongs to: the path of a document, or of the folder of an app or a series.
 * `contents` has the text of the documents that could be read.
 */
export function partsOf(items: readonly Listed[], contents: ReadonlyMap<string, string>): Map<string, string> {
  const parts = new Map<string, string>();
  const byPath = new Map(items.map((item) => [item.path, item]));

  // The innermost app wins, so a page's own app is not a part of the one around it.
  const apps = items.filter(({ path: file }) => path.posix.basename(file) === 'package.json').map(({ path: file }) => folderOf(file))
    .filter(Boolean).sort((a, b) => b.length - a.length);
  for (const { path: file, kind } of items) {
    const app = apps.find((folder) => inside(file, folder));
    if (app && !OWN.has(kind)) parts.set(file, app);
  }

  // A document in the same folder, or the nearest one above, is the better owner than one that only mentions it.
  const closeness = (document: string, file: string) => {
    const folder = folderOf(document);
    return folder === folderOf(file) ? Infinity : !folder || inside(file, folder) ? folder.length : -1;
  };
  const owners = new Map<string, string>();
  for (const [document, content] of contents) {
    const kind = byPath.get(document)?.kind;
    if (!kind) continue;
    for (const file of referencesOf(document, kind, content)) {
      const known = owners.get(file);
      if (file === document || !MEDIA.has(byPath.get(file)?.kind ?? 'text')) continue;
      if (!known || closeness(document, file) > closeness(known, file)) owners.set(file, document);
    }
  }
  for (const [file, document] of owners) parts.set(file, document);

  const series = new Map<string, string[]>();
  for (const { path: file, kind } of items) {
    const folder = folderOf(file);
    if (folder && kind === 'image' && !parts.has(file)) series.set(folder, [...series.get(folder) ?? [], file]);
  }
  for (const [folder, files] of series) if (files.length >= SERIES) for (const file of files) parts.set(file, folder);
  return parts;
}
