import { useEffect, useState } from 'react';
import { History } from 'lucide-react';
import { Button, IconButton, Popover, PopoverPopup, PopoverTrigger } from '../../design/index.js';
import { useBoardHistory, useUndoBoardChange, type DatabaseHistoryEntry, type FinishedBoardItem } from './boardHistory.js';
import { agoText, fullTimeText } from '../../lib/time.js';

interface BoardHistoryPopoverProps {
  workspaceId: string;
  active: boolean;
  readOnly: boolean;
  areaForFinished: (item: FinishedBoardItem) => string | undefined;
  onFinishedJump: (areaId: string) => void;
}

const FINISHED_PREVIEW_COUNT = 3;

function changeLabel(entry: DatabaseHistoryEntry): string {
  return `r${entry.revision} · ${entry.summary}`;
}

export function BoardHistoryPopover({ workspaceId, active, readOnly, areaForFinished, onFinishedJump }: BoardHistoryPopoverProps) {
  const [open, setOpen] = useState(false);
  const [showAllFinished, setShowAllFinished] = useState(false);
  const history = useBoardHistory(workspaceId, { enabled: active && open });
  const undo = useUndoBoardChange(workspaceId);
  const { isPending, reset } = undo;
  useEffect(() => {
    if (!active && open) {
      setOpen(false);
      setShowAllFinished(false);
      if (!isPending) reset();
    }
  }, [active, open, isPending, reset]);
  const changeOpen = (next: boolean) => {
    setOpen(next);
    if (!next) {
      setShowAllFinished(false);
      if (!undo.isPending) undo.reset();
    }
  };
  const target = undo.variables;
  const data = history.data;
  const finished = showAllFinished ? data?.finished : data?.finished.slice(0, FINISHED_PREVIEW_COUNT);
  const extraFinishedCount = (data?.finished.length ?? 0) - FINISHED_PREVIEW_COUNT;
  const showFeedback = undo.isPending || undo.isSuccess || undo.isError || history.isError;

  return (
    <Popover open={active && open} onOpenChange={changeOpen}>
      <PopoverTrigger render={<IconButton label="Board history" icon={<History aria-hidden="true" />} data-testid="board-history-button" className="nodrag nopan shrink-0" />} />
      <PopoverPopup
        role="dialog"
        aria-label="Board history"
        data-testid="board-history-popover"
        align="end"
        className="w-[min(26rem,calc(100vw-1.5rem))]"
        // Base UI wraps the content in a [data-current] element inside the viewport.
        viewportClassName="flex max-h-[min(75vh,var(--available-height))] flex-col overflow-hidden p-0 not-data-transitioning:overflow-hidden [--viewport-inline-padding:0px] [&>[data-current]]:flex [&>[data-current]]:min-h-0 [&>[data-current]]:flex-col"
      >
        {showFeedback && (
          <div className="max-h-36 shrink-0 overflow-y-auto border-b border-border bg-popover px-4 py-2.5 text-xs">
            {undo.isPending && target && <p className="break-words text-muted-foreground">Undoing {changeLabel(target)}…</p>}
            {undo.isSuccess && target && <p role="status" className="break-words text-success-foreground">Undid {changeLabel(target)}.</p>}
            {undo.isError && target && (
              <p role="alert" className="whitespace-pre-line break-words text-destructive-foreground">
                Could not undo {changeLabel(target)}. {undo.error.message}
              </p>
            )}
            {history.isError && <p role="alert" className="break-words text-destructive-foreground">{history.error.message}</p>}
          </div>
        )}
        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-3 text-sm">
          {!data && history.isPending && <p className="text-muted-foreground">Loading Board history…</p>}
          {data && (
            <>
              <section>
                <h2 className="font-semibold">Finished lately</h2>
                {finished?.length ? (
                  <ul className="mt-1 space-y-1">
                    {finished.map((item) => {
                      const areaId = areaForFinished(item);
                      return (
                        <li key={item.key} className="break-words">
                          {areaId ? (
                            <Button variant="ghost" size="xs" className="h-auto min-h-6 max-w-full justify-start whitespace-normal text-left text-sm"
                              onClick={() => { changeOpen(false); onFinishedJump(areaId); }}>
                              <span className="line-clamp-2" title={item.text}>{item.text}</span>
                            </Button>
                          ) : <span className="line-clamp-2 px-2" title={item.text}>{item.text}</span>}
                          <p className="px-2 text-xs text-muted-foreground">{item.by} · <time dateTime={item.at} title={fullTimeText(item.at)}>{agoText(item.at)}</time></p>
                        </li>
                      );
                    })}
                  </ul>
                ) : <p className="mt-1 text-muted-foreground">No recently finished work.</p>}
                {extraFinishedCount > 0 && (
                  <Button variant="ghost" size="xs" className="mt-1 text-xs" aria-expanded={showAllFinished}
                    onClick={() => setShowAllFinished((showAll) => !showAll)}>
                    {showAllFinished ? 'Show fewer' : `Show ${extraFinishedCount} more`}
                  </Button>
                )}
              </section>
              <section className="border-t border-border pt-3">
                <h2 className="font-semibold">What changed</h2>
                {data.entries.length ? (
                  <ul className="mt-1 divide-y divide-border">
                    {data.entries.map((entry, index) => {
                      const database = 'seq' in entry ? entry : undefined;
                      const pending = undo.isPending && target?.seq === database?.seq && target?.dbId === database?.dbId;
                      const label = database ? changeLabel(database) : '';
                      const alreadyUndone = database && (database.undoneBy !== null
                        || (undo.isSuccess && target?.dbId === database.dbId && undo.data.undid === database.seq));
                      return (
                        <li key={database ? `${database.dbId}:${database.seq}` : `${entry.kind}:${entry.at}:${index}`} className="flex items-start gap-2 py-2">
                          <div className="min-w-0 flex-1 break-words">
                            <p className="line-clamp-3" title={entry.summary}>{entry.summary}</p>
                            <p className="text-xs text-muted-foreground">
                              {entry.revision !== undefined && `r${entry.revision} · `}
                              {entry.by} · <time dateTime={entry.at} title={fullTimeText(entry.at)}>{agoText(entry.at)}</time>
                              {(entry.kind === 'import' || entry.kind === 'legacy') && ' · Imported summary'}
                              {alreadyUndone && ' · Undone'}
                            </p>
                          </div>
                          {!readOnly && database?.reversible && !alreadyUndone && (
                            <Button size="xs" variant="outline" aria-label={`${pending ? 'Undoing' : 'Undo'} ${label}`}
                              disabled={undo.isPending} onClick={() => undo.mutate(database)}>
                              {pending ? 'Undoing…' : 'Undo'}
                            </Button>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                ) : <p className="mt-1 text-muted-foreground">No recorded changes.</p>}
              </section>
            </>
          )}
        </div>
      </PopoverPopup>
    </Popover>
  );
}
