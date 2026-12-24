import { artifactTitle } from './artifactFiles.js';
import {
  normalizeCatalogPath,
  type DocumentCatalog,
  type DocumentCatalogFolder,
  type DocumentCatalogItem,
  type DocumentCatalogKind,
} from './documentsCatalog.js';

/** What a save, an upload or a move tells about one document, before the server lists it again. */
export interface CatalogEntry {
  path: string;
  kind: DocumentCatalogKind;
  size: number;
  modifiedAt: string;
  title?: string;
  excerpt?: string;
  author?: string;
  updatedBy?: string;
  /** The answer is the last word on who wrote it, also when it names nobody. */
  authorResolved?: boolean;
  editable?: boolean;
}

export const isEditableKind = (kind: DocumentCatalogKind) => kind === 'markdown' || kind === 'text' || kind === 'html';

function withFolderAndParents(known: readonly DocumentCatalogFolder[], folderPath: string): DocumentCatalogFolder[] {
  const folders = [...known];
  if (!folderPath) return folders;
  let path = '';
  for (const name of folderPath.split('/')) {
    const parent = path;
    path = path ? `${path}/${name}` : name;
    if (folders.some((folder) => folder.path === path)) continue;
    folders.push({
      path,
      name,
      parent,
      evidence: false,
      summary: '',
      folderCount: 0,
      docCount: 0,
      pictureCount: 0,
      evidenceCount: 0,
    });
  }
  return folders;
}

/** The catalog with this document added or brought up to date. `replacedPath` is where it was before a move. */
export function withCatalogItem(catalog: DocumentCatalog, entry: CatalogEntry, replacedPath?: string): DocumentCatalog {
  const path = normalizeCatalogPath(entry.path);
  if (!path) return catalog;
  const slash = path.lastIndexOf('/');
  const folder = slash < 0 ? '' : path.slice(0, slash);
  const known = catalog.items.find((item) => item.path === path);
  const author = entry.authorResolved ? entry.author : (entry.author ?? known?.author);
  const updatedBy = entry.authorResolved ? entry.updatedBy : (entry.updatedBy ?? known?.updatedBy);
  const next: DocumentCatalogItem = {
    path,
    name: slash < 0 ? path : path.slice(slash + 1),
    folder,
    kind: entry.kind,
    size: entry.size,
    modifiedAt: entry.modifiedAt,
    title: entry.title ?? known?.title ?? artifactTitle(path, '', []),
    excerpt: entry.excerpt ?? known?.excerpt ?? '',
    ...(author ? { author } : {}),
    ...(updatedBy ? { updatedBy } : {}),
    evidence: known?.evidence ?? false,
    editable: entry.editable ?? known?.editable ?? isEditableKind(entry.kind),
    ...(known?.readOnlyReason ? { readOnlyReason: known.readOnlyReason } : {}),
  };
  const remaining = replacedPath ? catalog.items.filter((item) => item.path !== replacedPath) : catalog.items;
  return {
    ...catalog,
    items: known ? remaining.map((item) => (item.path === path ? next : item)) : [...remaining, next],
    folders: withFolderAndParents(catalog.folders, folder),
    recent: replacedPath ? catalog.recent.map((item) => (item === replacedPath ? path : item)) : catalog.recent,
  };
}

export function withCatalogFolder(catalog: DocumentCatalog, folderPath: string): DocumentCatalog {
  const path = normalizeCatalogPath(folderPath);
  return path ? { ...catalog, folders: withFolderAndParents(catalog.folders, path) } : catalog;
}
