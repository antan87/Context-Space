import { Archive, ArchiveRestore, Copy, Trash2 } from 'lucide-react';
import { MenuItem } from '../../design/index.js';
import { copyContextPrompt } from '../../features/workspace-shell/copyContextPrompt.js';
import type { Feature } from '../../types.js';
import type { ShowToast } from './types.js';
import type { Restore } from './useRestore.js';

/** What can be done with the workspace as a whole, at the end of its menu. */
export function WorkspaceMenuItems({ workspace, restore: { restore, restoring }, onArchive, onDelete, deleting, showToast }: {
  workspace: Feature;
  restore: Restore;
  onArchive?: (workspaceId: string) => void;
  onDelete: (workspaceId: string) => void;
  deleting: boolean;
  showToast?: ShowToast;
}) {
  const id = workspace.branchName;
  const copyContext = async () => {
    if (await copyContextPrompt(workspace)) showToast?.('AI context prompt copied to clipboard!', 'success');
    else showToast?.('Could not copy prompt to clipboard. Please check browser permissions.', 'error');
  };
  return <>
    <MenuItem onClick={() => void copyContext()} className="flex items-center gap-2 text-xs py-1.5">
      <Copy size={12} /> <span>Copy AI Context</span>
    </MenuItem>
    {workspace.archivedAt ? restore && (
      <MenuItem onClick={() => void restore()} disabled={restoring} className="flex items-center gap-2 text-xs py-1.5">
        <ArchiveRestore size={12} /> <span>{restoring ? 'Restoring…' : 'Restore workspace'}</span>
      </MenuItem>
    ) : onArchive && (
      <MenuItem onClick={() => onArchive(id)} className="flex items-center gap-2 text-xs py-1.5">
        <Archive size={12} /> <span>Archive workspace…</span>
      </MenuItem>
    )}
    <MenuItem onClick={() => onDelete(id)} disabled={deleting}
      className="flex items-center gap-2 text-xs py-1.5 text-destructive hover:bg-destructive/10">
      <Trash2 size={12} />
      <span>{deleting ? 'Deleting…' : 'Delete workspace…'}</span>
    </MenuItem>
  </>;
}
