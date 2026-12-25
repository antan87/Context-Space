/**
 * What the person reaches for now and then on the Board: what is new, the search and the history. The Now line shows them at its end; on
 * the roads, which have no line above them, they stand as icons in the corner.
 */

import { useLayoutEffect, useRef, useState, type Ref } from 'react';
import { Newspaper, Search } from 'lucide-react';

import { Button, IconButton, Popover, PopoverPopup } from '../../design/index.js';
import { newsHeading, type WhatsNewView } from '../plan/whatsNew.js';
import { newsButtonLabel, type NewsLine } from './nowLine.js';
import { BoardHistoryPopover } from './BoardHistoryPopover.js';
import type { FinishedBoardItem } from './boardHistory.js';

export interface BoardToolsProps {
  workspaceId: string;
  active?: boolean;
  /** The news list the news button opens, with the lines that go somewhere. */
  news?: WhatsNewView;
  newsCount: number;
  newsLines: NewsLine[];
  readOnly?: boolean;
  gotIt: { pending: boolean; error?: string; onGotIt: () => void };
  onNewsLine: (line: NewsLine) => void;
  returnNewsLine?: { key: string; sequence: number };
  onSearch: () => void;
  areaForFinished: (item: FinishedBoardItem) => string | undefined;
  onFinishedJump: (areaId: string) => void;
}

/** `words`: how "What's new" is written, for the line. Without them it is an icon with a dot. */
export function BoardTools({ workspaceId, active = true, news, newsCount, newsLines, readOnly = false, gotIt, onNewsLine, returnNewsLine, onSearch, areaForFinished, onFinishedJump, words, searchRef }: BoardToolsProps & { words?: string; searchRef?: Ref<HTMLButtonElement> }) {
  const [newsOpen, setNewsOpen] = useState(false);
  const showNews = active && newsOpen;
  const newsButton = useRef<HTMLButtonElement>(null);
  const newsList = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (returnNewsLine) setNewsOpen(Boolean(newsButton.current && newsLines.some((line) => line.key === returnNewsLine.key && (line.jump || line.knowledge || line.reviewCommit || line.lineNote))));
    // A return request is handled once, using the news present at that moment.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [returnNewsLine]);
  useLayoutEffect(() => {
    if (!active && newsOpen) setNewsOpen(false);
  }, [active, newsOpen]);
  useLayoutEffect(() => {
    if (!showNews || !returnNewsLine) return;
    const frame = requestAnimationFrame(() => {
      Array.from(newsList.current?.querySelectorAll('button') ?? []).find((button) => button.dataset.newsKey === returnNewsLine.key)?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [showNews, returnNewsLine]);
  const newsLabel = newsButtonLabel(newsCount);
  const opensNews = { ref: newsButton, 'data-testid': 'board-now-news', 'aria-expanded': showNews, 'aria-haspopup': 'dialog', onClick: () => setNewsOpen((open) => !open) } as const;

  return (
    <>
      {newsCount > 0 && news && (
        <Popover open={showNews} onOpenChange={setNewsOpen}>
          {words !== undefined
            ? <button type="button" {...opensNews} aria-label={newsLabel} title={newsLabel} className={words}>What&apos;s new</button>
            : <IconButton {...opensNews} label={newsLabel} className="relative" icon={<><Newspaper aria-hidden="true" /><span aria-hidden="true" className="absolute top-0.5 right-0.5 size-1.5 rounded-full bg-primary" /></>} />}
          <PopoverPopup anchor={newsButton} align="end" className="w-[min(26rem,calc(100vw-1.5rem))]" viewportClassName="py-2 [--viewport-inline-padding:--spacing(2)]">
            <div ref={newsList} role="dialog" aria-label="What is new" data-testid="board-news-list" className="w-full min-w-0">
              <p className="px-2 pb-1 text-xs text-muted-foreground">{newsHeading(news)}</p>
              <ul className="max-h-[min(50vh,20rem)] space-y-0.5 overflow-y-auto">
                {newsLines.map((line, index) => (
                  <li key={`${index}-${line.text}`}>
                    {line.jump || line.knowledge || line.reviewCommit || line.lineNote ? (
                      <button type="button" data-news-key={line.key} onClick={() => { setNewsOpen(false); onNewsLine(line); }} className="block min-h-6 w-full cursor-pointer rounded-md px-2 py-1 text-left text-[13px] leading-[18px] text-foreground outline-none hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring">{line.text}</button>
                    ) : (
                      <span className="block min-h-6 px-2 py-1 text-[13px] leading-[18px] text-muted-foreground">{line.text}</span>
                    )}
                  </li>
                ))}
              </ul>
              {gotIt.error && <p role="alert" className="px-2 pt-1 text-xs text-destructive">{gotIt.error}</p>}
              {!readOnly && (
                <div className="flex justify-end px-2 pt-2">
                  <Button size="xs" disabled={gotIt.pending} onClick={() => { gotIt.onGotIt(); setNewsOpen(false); }}>Got it</Button>
                </div>
              )}
            </div>
          </PopoverPopup>
        </Popover>
      )}
      <IconButton ref={searchRef} label="Search the board" shortcut="/" icon={<Search aria-hidden="true" />} onClick={onSearch} className="nodrag nopan shrink-0" />
      <BoardHistoryPopover key={workspaceId} workspaceId={workspaceId} active={active} readOnly={readOnly} areaForFinished={areaForFinished} onFinishedJump={onFinishedJump} />
    </>
  );
}
