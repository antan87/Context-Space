import { useState } from 'react';
import { Button } from '../design/index.js';
import { safeCopyToClipboard } from '../lib/clipboard.js';

export function DraftRecovery({ label, text, restore, restoreBlocked, discard, hint, copyError }: {
  label: string;
  text: string;
  restore?: (opener: HTMLButtonElement) => void;
  restoreBlocked?: string;
  discard: () => void;
  hint?: string;
  copyError: string;
}) {
  const [shown, setShown] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  return (
    <div className="border-b border-border px-2 py-1 text-xs">
      <div className="flex flex-wrap items-center gap-x-2">
        <p role="status" className="min-w-0 break-words">{label}</p>
        {restore && <Button type="button" size="sm" variant="ghost" disabled={Boolean(restoreBlocked)}
          title={restoreBlocked} onClick={(event) => restore(event.currentTarget)}>Restore</Button>}
        <Button type="button" size="sm" variant="ghost" aria-expanded={shown}
          onClick={() => setShown((previous) => !previous)}>{shown ? 'Hide' : 'Show'}</Button>
        <Button type="button" size="sm" variant="ghost" onClick={discard}>Discard</Button>
      </div>
      {shown && <div className="space-y-1 px-1 pb-1">
        {hint && <p className="text-muted-foreground">{hint}</p>}
        <p className="whitespace-pre-wrap break-words">{text}</p>
        <Button type="button" size="sm" variant="ghost"
          onClick={async () => setCopyFailed(!await safeCopyToClipboard(text))}>Copy</Button>
        {copyFailed && <p role="alert">{copyError}</p>}
      </div>}
    </div>
  );
}
