import { Eye } from 'lucide-react';
import { useMemo } from 'react';
import { cn } from '../lib/utils.js';
import { useWindowAttentive } from '../features/chat/useChatAttention.js';
import type { Feature } from '../types.js';
import { useWorkedElsewhere } from './workedElsewhere.js';

export const ONLY_LOOKING = 'Only looking: you last wrote to an AI in another workspace';

/** The open workspace is one that is only looked at. */
export function LookingIcon({ className }: { className?: string }) {
  return <span role="img" aria-label="Only looking" title={ONLY_LOOKING} className={cn('inline-flex size-4 shrink-0 items-center justify-center text-primary', className)}>
    <Eye size={15} aria-hidden="true" />
  </span>;
}

/** The same beside the name of the page. It reads the chat itself, so that a word in it does not draw the page again. */
export function PageLookingIcon({ workspace, workspaces }: { workspace: Feature; workspaces: Feature[] }) {
  const activeIds = useMemo(() => workspaces.filter(entry => !entry.archivedAt).map(entry => entry.branchName), [workspaces]);
  return useWorkedElsewhere(workspaces, activeIds, workspace, useWindowAttentive()) ? <LookingIcon /> : null;
}
