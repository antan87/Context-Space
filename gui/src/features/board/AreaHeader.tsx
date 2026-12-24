/**
 * The line above an open Area: the ways back, its name and what is left in it. `children` are the buttons at its right end.
 */

import type { ReactNode, Ref } from 'react';
import { ChevronLeft } from 'lucide-react';
import { Badge, Button } from '../../design/index.js';
import { cn } from '../../lib/utils.js';
import { stepsText, waitingText } from './areas/words.js';
import type { BoardArea } from './areas/types.js';
import { formatWorkspaceFileCounts } from './workspaceFilesArea.js';

interface AreaHeaderProps {
  area: BoardArea;
  headingId: string;
  /** The title of an answer, which takes the keyboard when its Refresh button goes. */
  titleRef: Ref<HTMLHeadingElement>;
  backRef: Ref<HTMLButtonElement>;
  /** Back to the Area this one was opened from. */
  back: { label: string; onBack: () => void } | undefined;
  onBoard: () => void;
  /** How many questions wait: said here only when nothing below says it. */
  showsWaiting: boolean;
  /** How many steps are done, or how many files there are: likewise. */
  showsCounts: boolean;
  /** Opens the Area an answer is about. */
  onAbout: (from: HTMLElement) => void;
  children: ReactNode;
}

export function AreaHeader({ area: { data }, headingId, titleRef, backRef, back, onBoard, showsWaiting, showsCounts, onAbout, children }: AreaHeaderProps) {
  const isAnswer = data.kind === 'questions';
  return (
    <header className="@container shrink-0 border-b border-border/60">
    {/* One 48 px line from 22rem up; narrower than that (a phone) the title keeps 7rem and the buttons wrap under it, so that nothing is pushed out */}
    <div className={cn("flex min-h-12 flex-wrap items-center gap-x-1 gap-y-1 px-3 py-1.5 @[22rem]:flex-nowrap @[22rem]:gap-x-1.5 @[22rem]:py-0", isAnswer && "@[22rem]:flex-wrap @[22rem]:py-1.5")}>
      {back && (
        <Button
          type="button"
          size="xs"
          variant="outline"
          className="max-w-40 shrink min-w-0 gap-1 font-medium"
          data-testid="board-back-button"
          aria-label={`Back to ${back.label}`}
          title={`Back to ${back.label} (Alt+←)`}
          onClick={back.onBack}
        >
          <ChevronLeft aria-hidden="true" className="size-3.5 shrink-0" />
          <span className="truncate">{back.label}</span>
        </Button>
      )}
      <Button
        ref={backRef}
        type="button"
        size="xs"
        variant="outline"
        className="shrink-0"
        onClick={onBoard}
      >
        Board ›
      </Button>
      <h2
        ref={isAnswer ? titleRef : undefined}
        tabIndex={isAnswer ? -1 : undefined}
        id={headingId}
        className={cn(
          'max-w-full text-sm font-semibold text-foreground',
          // An answer's question may take two lines rather than be cut short
          isAnswer ? 'line-clamp-2 break-words' : 'truncate',
          back
            ? 'min-w-[7.5rem] @[22rem]:min-w-[7.5rem]'
            : 'min-w-[7rem] @[22rem]:min-w-[2rem]',
          isAnswer && 'min-w-[12rem] flex-1 @[22rem]:min-w-[12rem]',
        )}
        title={data.title}
      >
        {data.title}
      </h2>
      {data.kind === 'checkpoint' && data.done && (
        <span className="sr-only shrink-0 @[26rem]:not-sr-only"><Badge variant="success">Done</Badge></span>
      )}
      {data.waitingCount > 0 && showsWaiting && (
        <span className="sr-only shrink-0 @[26rem]:not-sr-only"><Badge variant="warning">{waitingText(data.waitingCount)}</Badge></span>
      )}
      {data.kind !== 'work' && !isAnswer && showsCounts && (
        <span className="sr-only shrink-0 whitespace-nowrap text-[12.5px] text-muted-foreground @[34rem]:not-sr-only @[34rem]:inline">
          {data.kind === 'files'
            ? formatWorkspaceFileCounts(data).join(' · ')
            : stepsText(data)}
        </span>
      )}
      {data.about && (
        <Button
          type="button"
          size="xs"
          variant="outline"
          className="nodrag nopan min-h-[24px] max-w-[14rem] min-w-0 shrink gap-1 text-[12.5px] font-medium"
          data-testid="board-about-button"
          aria-label={`About: ${data.about.title}`}
          title={`About: ${data.about.title}`}
          onClick={(event) => onAbout(event.currentTarget)}
        >
          <span className="truncate">About: {data.about.title}</span>
        </Button>
      )}
      <div className="ml-auto flex shrink-0 items-center gap-0.5 @[34rem]:gap-1">
        {children}
      </div>
    </div>
    </header>
  );
}
