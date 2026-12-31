/**
 * @module shared/documents
 * The documents of a workspace: the list of them, and why one could not be saved.
 */

export type DocumentCatalogKind = 'markdown' | 'text' | 'html' | 'pdf' | 'image' | 'video' | 'download';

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
  /** It is only a part of this document, or of the app or series of pictures in this folder. */
  partOf?: string;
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

/** A source document of the work: a stored text or a link. */
export interface WorkDocument {
  id: string;
  title: string;
  role: 'requirements' | 'design' | 'evidence' | 'reference';
  status: 'draft' | 'approved' | 'superseded';
  scope: { milestoneId?: string; project?: boolean };
  summary: string;
  filename?: string;
  url?: string;
  createdAt: string;
  updatedAt: string;
}

/** The current assignment and its sources. */
export interface WorkGuidance {
  version: 1;
  revision: number;
  workType: 'bug' | 'feature' | 'performance' | 'refactor' | 'rewrite';
  size: 'small' | 'standard' | 'epic';
  assignment: {
    stage: 'investigate' | 'design' | 'implement' | 'verify' | 'review' | 'release';
    objective: string;
    expectedOutput: string;
    stopCondition: string;
    milestoneId?: string;
  };
  documents: WorkDocument[];
}
