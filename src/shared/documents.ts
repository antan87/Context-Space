/**
 * @module shared/documents
 * The documents of a workspace: the list of them, and why one could not be saved.
 */

export type DocumentCatalogKind = 'markdown' | 'text' | 'html' | 'pdf' | 'image' | 'download';

export interface DocumentCatalogItem {
  path: string;
  name: string;
  folder: string;
  kind: DocumentCatalogKind;
  size: number;
  modifiedAt: string;
  title: string;
  excerpt: string;
  firstLine?: string;
  author?: string;
  updatedBy?: string;
  evidence: boolean;
  editable: boolean;
  readOnlyReason?: string;
}

export interface DocumentCatalogFolder {
  path: string;
  name: string;
  parent: string;
  evidence: boolean;
  summary: string;
  folderCount: number;
  docCount: number;
  pictureCount: number;
  evidenceCount: number;
}

export interface DocumentCatalog {
  items: DocumentCatalogItem[];
  folders: DocumentCatalogFolder[];
  recent: string[];
}

export type DocumentConflictCode = 'CONFLICT' | 'ALREADY_EXISTS';
