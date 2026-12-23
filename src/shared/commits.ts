/**
 * @module shared/commits
 * Commits, the files in them, and what changed in a file.
 */

/** Recognized forge kinds. */
export type ForgeKind = 'github' | 'gitlab' | 'azure' | 'bitbucket' | 'unknown';

/** Local and origin branches of a repository. */
export interface RepoBranches {
  /** Local branch names. */
  local: string[];
  /** Branches on origin (without the `origin/` prefix, `origin/HEAD` excluded). */
  remote: string[];
}

export type SymbolKindLabel =
  | 'class'
  | 'interface'
  | 'constructor'
  | 'method'
  | 'function'
  | 'property'
  | 'type'
  | 'enum'
  | 'variable';

export interface ExtractedSymbol {
  name: string;
  kind: number;
  kindLabel: SymbolKindLabel;
  lineNumber: number;
  endLineNumber?: number;
  column: number;
  containerName?: string;
}

export type OmittedReason = 'binary' | 'too-large';

export type CommitFileStatus = 'added' | 'modified' | 'deleted' | 'renamed' | 'copied' | 'other';

export interface CommitDetailFile {
  path: string;
  oldPath?: string;
  status: CommitFileStatus;
  additions: number | null;
  deletions: number | null;
}

export interface CommitDetail {
  repo: string;
  sha: string;
  shortSha: string;
  author: string;
  at: string;
  subject: string;
  body: string;
  parents: string[];
  files: CommitDetailFile[];
  moreFiles: number;
  additions: number;
  deletions: number;
  pushed: boolean;
  forge: ForgeKind | null;
  webUrl: string | null;
}

export interface CommitFileDiff {
  repo: string;
  repoPath: string;
  sha: string;
  file: string;
  oldFile?: string;
  diff: string;
  fileContent: string;
  originalContent: string;
  symbols: ExtractedSymbol[];
  contentOmitted?: OmittedReason;
  diffOmitted?: true;
}

/** One changed file of a repository, as Git lists it. */
export interface ChangedFile {
  file: string;
  type: string;
  rawStatus: string;
  additions: number;
  deletions: number;
  /** Size and mtime of a changed file on disk, so a viewer can tell when its diff changed. */
  size?: number;
  mtimeMs?: number;
}
