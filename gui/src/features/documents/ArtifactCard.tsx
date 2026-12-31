import { FileImage, FileText, Film } from 'lucide-react';
import { HtmlThumbnail } from '../../components/HtmlThumbnail.js';
import { cn } from '../../lib/utils.js';
import { artifactAuthorLabel, artifactEditedLabel, artifactFullCalendarDate } from './artifactAuthor.js';
import { isSkillCopy } from './artifactFiles.js';
import { artifactDescription, descriptionParts, type ArtifactRow } from './artifactGroups.js';

const CARD_SURFACE =
  'rounded-card border border-border bg-card text-left transition-all duration-120 hover:border-border-hover hover:shadow-card-hover focus-visible:outline-2 focus-visible:outline-ring focus-visible:-outline-offset-1 cursor-pointer';

/** One artifact in the list. `section` is remembered with it, so that closing the document finds the same card again. */
export function ArtifactCard({ item, section, unsaved, parts = 0, now, workspaceId, onOpen }: {
  item: ArtifactRow;
  section: string;
  /** The person has text in this document that is not saved. */
  unsaved: boolean;
  /** How many files are only a part of it. */
  parts?: number;
  now: Date;
  workspaceId?: string;
  onOpen: (item: ArtifactRow, card: HTMLElement) => void;
}) {
    const edited = artifactEditedLabel({
      modifiedAt: item.modifiedAt,
      updatedBy: item.updatedBy,
      author: item.author,
      now,
    });
    const fullDate = artifactFullCalendarDate(item.modifiedAt);
    const authorLabel = artifactAuthorLabel(item.author);
    const description = artifactDescription(item);
    const group = item.repo || item.folder;
    const isSkill = isSkillCopy(item.path);
    const hasFooter = Boolean(isSkill || group || authorLabel || parts);
    const showHtmlThumb = item.kind === 'html' && Boolean(workspaceId);
    const Icon = item.kind === 'image' ? FileImage : item.kind === 'video' ? Film : FileText;
    return <button type="button" data-doc-path={item.path} data-doc-repo={item.repo}
      data-doc-card-section={section} title={[authorLabel, item.repo, item.path, item.claudePath].filter(Boolean).join(' · ')}
      className={cn(CARD_SURFACE, 'grid w-full min-w-0 grid-cols-[auto_minmax(0,1fr)] items-start gap-2.5 px-3.5 py-2.5')}
      onClick={event => onOpen(item, event.currentTarget)}>
      {showHtmlThumb ? (
        <HtmlThumbnail
          workspaceId={workspaceId!}
          path={item.path}
          repo={item.repo}
          className="h-14 w-24 shrink-0 rounded-md border border-border"
        />
      ) : (
        <Icon aria-hidden="true" className="mt-1 size-4 text-muted-foreground" />
      )}
      <span className="min-w-0">
        <span className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
          <span className="min-w-40 flex-1 truncate text-sm font-semibold" data-artifact-title="">{item.title}</span>
          {edited && <time dateTime={item.modifiedAt || undefined} title={fullDate || undefined} className="max-w-full truncate text-xs tabular-nums text-muted-foreground">{edited}</time>}
        </span>
        {unsaved && <span className="block text-xs text-muted-foreground">Unsaved draft</span>}
        {description && <span className="mt-0.5 block truncate text-sm text-muted-foreground">
          {descriptionParts(description).map((part, index) => part.code
            ? <code key={index} className="rounded-sm bg-muted px-1 font-mono text-xs text-foreground">{part.text}</code>
            : part.text)}
        </span>}
        {hasFooter && <span className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1">
          {isSkill && <span className="text-xs text-muted-foreground">Skill</span>}
          {group && !isSkill && <span className="max-w-full truncate rounded-sm bg-muted px-1.5 text-xs">{group.split('/').at(-1)}</span>}
          {authorLabel && <span className="text-xs font-medium text-foreground/85" data-artifact-author="">{authorLabel}</span>}
          {parts > 0 && <span className="text-xs text-muted-foreground">Shows {parts} {parts === 1 ? 'file' : 'files'}</span>}
        </span>}
        {item.exact && <span className="block text-xs text-muted-foreground">Exact match</span>}
      </span>
    </button>;
}
