/**
 * The buttons of the Board's own corner and of an Area's header. In a header (`inArea`) a narrow Board shows the icon alone: the
 * name and the tooltip stay, and the pane icons and Close are never pushed out.
 */

import { Code2, ListPlus, Plus, StickyNote } from 'lucide-react';
import { Button, IconButton } from '../../design/index.js';
import { cn } from '../../lib/utils.js';
import { filesChangedText } from '../changes/changeSummary.js';

export function NoteButton({ onPress, inArea = false }: { onPress: () => void; inArea?: boolean }) {
  if (inArea) {
    return (
      <>
        <IconButton
          label="Add a note"
          variant="outline"
          size="sm"
          icon={<StickyNote aria-hidden="true" />}
          className="nodrag nopan cursor-pointer @[44rem]:hidden"
          data-testid="area-add-note-icon"
          onClick={onPress}
        />
        <Button
          size="sm"
          variant="outline"
          title="Add a note"
          aria-label="Add a note"
          className="nodrag nopan hidden gap-1.5 px-2.5 text-[12.5px] font-medium @[44rem]:inline-flex"
          onClick={onPress}
        >
          <Plus className="size-4" aria-hidden="true" />
          <span className="sr-only">+ </span>
          <span>Note</span>
        </Button>
      </>
    );
  }
  return (
    <Button
      size="sm"
      variant="outline"
      title="Add a note"
      className="nodrag nopan gap-1.5 text-[12.5px] font-medium"
      onClick={onPress}
    >
      <Plus className="size-4" aria-hidden="true" />
      <span className="sr-only">+ </span>
      <span>Note</span>
    </Button>
  );
}

/** The way into the Code window, with the count of the files changed and not committed yet. Narrower than 44rem the count stays longer than the word. */
export function ReviewButton({ files, onPress, inArea = false }: { files: number; onPress: (opener: HTMLElement) => void; inArea?: boolean }) {
  const name = files > 0 ? `Review, ${filesChangedText(files)}` : 'Review';
  return (
    <Button
      size="sm"
      variant="outline"
      title={name}
      aria-label={name}
      data-testid="board-code-button"
      className={cn('nodrag nopan min-h-[24px] cursor-pointer gap-1.5 px-2.5 text-[12.5px] font-medium', inArea && 'gap-0.5 px-1 @[34rem]:gap-1 @[34rem]:px-1.5 @[44rem]:gap-1.5 @[44rem]:px-2.5')}
      onClick={(event) => onPress(event.currentTarget)}
    >
      <Code2 className="size-4" aria-hidden="true" />
      <span className={inArea ? 'hidden @[44rem]:inline' : undefined}>Review</span>
      {files > 0 && <span className={cn('tabular-nums text-muted-foreground', inArea && 'hidden @[30rem]:inline')}>{files}</span>}
    </Button>
  );
}

export function AddStepButton({ onPress }: { onPress: () => void }) {
  return (
    <>
      <IconButton
        label="Add a step"
        variant="outline"
        size="sm"
        icon={<ListPlus aria-hidden="true" />}
        className="nodrag nopan cursor-pointer @[44rem]:hidden"
        data-testid="area-add-step-icon"
        onClick={onPress}
      />
      <Button
        size="sm"
        variant="outline"
        data-testid="area-add-step-button"
        title="Add a step"
        aria-label="Add a step"
        className="nodrag nopan hidden min-h-[24px] cursor-pointer gap-1.5 px-2.5 text-[12.5px] font-medium @[44rem]:inline-flex"
        onClick={onPress}
      >
        <Plus className="size-4" aria-hidden="true" />
        <span className="sr-only">+ </span>
        <span>Step</span>
      </Button>
    </>
  );
}
