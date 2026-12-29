import type { DocumentPreviewData } from '../work-guidance/DocumentPreview.js';
import { mergeAiInstructionsAuthorship, withClaudeInstructions, type ArtifactRow } from './artifactGroups.js';
import { isEditableKind } from './catalogCache.js';
import { isManagedReadOnlyItem } from './documentMutations.js';
import type { DocumentCatalogItem, DocumentCatalogKind } from './documentsCatalog.js';

/** The server's answer about one document. `updatedAt` is 0 until the first answer; a later failure keeps the last one. */
export interface PreviewAnswer {
  data?: DocumentPreviewData;
  updatedAt: number;
}

export const isBinaryKind = (kind: DocumentCatalogKind) => kind === 'image' || kind === 'video' || kind === 'pdf' || kind === 'download';

/** What the reader draws. `claude` is given for the AI's instructions, which CLAUDE.md adds to: both are shown as one. */
export function readerPreview({ path, kind, item, answer, claude }: {
  path: string;
  kind: DocumentCatalogKind;
  item: DocumentCatalogItem | null;
  answer: PreviewAnswer;
  claude?: PreviewAnswer;
}): DocumentPreviewData | null {
  if (isBinaryKind(kind)) {
    const author = answer.updatedAt > 0 && answer.data ? answer.data : item;
    return {
      name: path,
      kind,
      size: answer.data?.size ?? item?.size,
      modifiedAt: answer.data?.modifiedAt ?? item?.modifiedAt,
      ...(author?.author ? { author: author.author } : {}),
      ...(author?.updatedBy ? { updatedBy: author.updatedBy } : {}),
    };
  }
  if (!answer.data) return null;
  if (!claude) return answer.data;
  if (claude.updatedAt === 0 || !claude.data) {
    // Suppress single-source byline until both AGENTS.md and CLAUDE.md resolve.
    return { ...answer.data, author: undefined, updatedBy: undefined };
  }
  const merged = mergeAiInstructionsAuthorship(answer.data, claude.data);
  return {
    ...answer.data,
    author: merged.author,
    updatedBy: merged.updatedBy,
    modifiedAt: merged.modifiedAt ?? answer.data.modifiedAt,
    content: answer.data.content !== undefined && claude.data.content !== undefined
      ? withClaudeInstructions(answer.data.content, claude.data.content)
      : answer.data.content,
  };
}

export interface ReaderByline {
  modifiedAt?: string;
  author?: string;
  updatedBy?: string;
}

/**
 * Who wrote the open document and when. An answer about the document wins over the list, also when it names nobody.
 * `waiting` holds the names back while the other half of the AI's instructions may still change them.
 */
export function readerByline({ preview, answered, waiting, item, repoItem }: {
  preview: DocumentPreviewData | null;
  answered: boolean;
  waiting: boolean;
  item: DocumentCatalogItem | null;
  repoItem?: ArtifactRow;
}): ReaderByline {
  const modifiedAt = preview?.modifiedAt ?? item?.modifiedAt ?? repoItem?.modifiedAt;
  if (waiting) return { modifiedAt };
  if (answered && preview) return { modifiedAt, author: preview.author, updatedBy: preview.updatedBy };
  return {
    modifiedAt,
    author: preview?.author ?? item?.author ?? repoItem?.author,
    updatedBy: preview?.updatedBy ?? item?.updatedBy ?? repoItem?.updatedBy,
  };
}

export interface ReaderAccess {
  editable: boolean;
  movable: boolean;
  /** Said above the document when ContextSpace itself looks after the file. */
  reason?: string;
}

/** What may be done to the open document. */
export function readerAccess({ path, repo, kind, item, preview, readOnly }: {
  path: string;
  repo?: string;
  kind: DocumentCatalogKind;
  item: DocumentCatalogItem | null;
  preview: DocumentPreviewData | null;
  readOnly: boolean;
}): ReaderAccess {
  const managed = item ? isManagedReadOnlyItem(item) : path.toLowerCase() === 'agents.md';
  const given = preview?.readOnlyReason ?? item?.readOnlyReason;
  const reason = path.toLowerCase() === 'plan.md' && given === 'Managed on the Board database — edit steps on the Board.'
    ? 'Edit the plan on the Board'
    : given;
  const saysWhy = !readOnly && (managed || reason === "ContextSpace's own store file cannot be edited directly.");
  return {
    editable: !readOnly && !repo && !managed && isEditableKind(kind) && (item?.editable ?? true) && (preview?.editable ?? true),
    movable: !readOnly && !repo && !managed,
    ...(saysWhy && reason ? { reason } : {}),
  };
}
