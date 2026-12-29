import { X } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { IconButton } from '../../../design/index.js';

/**
 * What a limit does to the chat, said once in one line above the message box. After that the clock on the agent's icon
 * says it, and its card has the same actions. `about` names the event: another one is said again.
 */
export function LimitNote({ about, text, children }: { about: string | null; text: string; children: ReactNode }) {
  const [seen, setSeen] = useState<string | null>(null);
  if (about === null || about === seen) return null;
  return (
    <div role="group" aria-label="Usage limit" data-limit-note=""
      className="mb-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 rounded-card border border-state-needs/40 bg-state-needs/8 py-1 pl-2.5 pr-1 text-xs">
      {text && <p role="status" className="min-w-40 flex-1">{text}</p>}
      <div className="ml-auto flex min-w-0 items-center gap-1">
        {children}
        <IconButton type="button" size="xs" label="Got it" icon={<X className="size-3.5" aria-hidden="true" />} onClick={() => setSeen(about)} />
      </div>
    </div>
  );
}
