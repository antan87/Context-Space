import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { ArchiveWorkspaceDialog } from '../components/ArchiveWorkspaceDialog.js';
import { DeleteWorkspaceDialog } from '../components/DeleteWorkspaceDialog.js';
import { lineNoteDraftStore } from '../features/changes/lineNoteDrafts.js';
import { dropConversationDrafts } from '../features/chat/conversationDrafts.js';
import { floatingChatStore } from '../features/chat/floatingChatStore.js';
import { RUNNING_TERMINALS_KEY } from '../features/chat/useRunningTerminals.js';
import { endWorkspaceSession } from '../features/workspace-shell/endWorkspaceSession.js';
import { apiFetch } from '../lib/api/client.js';
import { API_BASE } from '../lib/apiBase.js';
import { workspaceDraftKeys } from '../lib/draftStorage.js';
import type { Feature } from '../types.js';
import { onArchiveRequest } from '../lib/places/archiveRequest.js';
import type { ShowToast } from './useToasts.js';

/** Archiving, restoring and deleting a workspace, with the dialogs that ask first. */
export function useWorkspaceRemoval({ workspaces, activeWsId, refresh, showToast }: {
  workspaces: readonly Feature[];
  activeWsId: string | null;
  refresh: () => Promise<void>;
  showToast: ShowToast;
}) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [workspaceToDelete, setWorkspaceToDelete] = useState<string | null>(null);
  const [workspaceToArchive, setWorkspaceToArchive] = useState<string | null>(null);
  const [deleteWsLoading, setDeleteWsLoading] = useState<string | null>(null);

  useEffect(() => onArchiveRequest(setWorkspaceToArchive), []);

  const handleArchived = async (wsName: string) => {
    // A record has no session: its terminals stop and its tab closes, without moving the person to another chat.
    const ended = await endWorkspaceSession(wsName);
    void queryClient.invalidateQueries({ queryKey: RUNNING_TERMINALS_KEY });
    await refresh();
    if (ended.failed > 0) {
      showToast(`Archived ${wsName}, but ${ended.failed === 1 ? 'a running session' : `${ended.failed} running sessions`} could not be stopped and may still be running.`, 'error');
      return;
    }
    showToast(`Archived ${wsName}.${ended.stopped > 0 ? ' Its running session was stopped.' : ''} Its record stays readable under Archived workspaces.`, 'success');
  };

  const handleUnarchiveWorkspace = async (wsName: string) => {
    try {
      await apiFetch(`/api/workspace/${encodeURIComponent(wsName)}/unarchive`, { method: 'POST' });
      await refresh();
      showToast(`Restored ${wsName}. Prepare a repository for editing to work in it again.`, 'success');
    } catch (error) {
      showToast(`Could not restore ${wsName}: ${error instanceof Error ? error.message : String(error)}`, 'error');
    }
  };

  const confirmDeleteWorkspace = async (wsName: string) => {
    setDeleteWsLoading(wsName);
    try {
      const encodedId = encodeURIComponent(wsName);
      const res = await fetch(`${API_BASE}/api/workspace/${encodedId}`, {
        method: 'DELETE',
      });
      const data = await res.json();
      if (res.ok && data.success) {
        if (data.deletedWorkspace) {
          const keys = workspaceDraftKeys(data.deletedWorkspace);
          const removed = [keys.current, keys.legacy].flatMap((key) => [
            dropConversationDrafts(key), lineNoteDraftStore.drop(key),
          ]);
          if (removed.some((ok) => !ok)) showToast('The workspace was deleted, but its saved drafts could not be removed.', 'error');
        }
        // Its session tab goes with it, or the sidebar keeps a row that leads to a workspace that is not there.
        floatingChatStore.removeTab(wsName);
        // The list is read again before leaving, or the address that leads to "a workspace" still finds this one.
        await refresh();
        if (activeWsId === wsName) {
          // Leave the deleted workspace's URL too — otherwise a reload would
          // re-select the dead id and poll its services endpoint forever.
          navigate('/workspaces');
        }
        showToast(`Workspace ${wsName} successfully deleted.`, 'success');
        setWorkspaceToDelete(null);
      } else {
        showToast(`Failed to delete workspace: ${data.error || 'Unknown error'}`, 'error');
      }
    } catch (e) {
      console.error(e);
      showToast('Network error while deleting workspace.', 'error');
    } finally {
      setDeleteWsLoading(null);
    }
  };

  const dialogs = <>
    <DeleteWorkspaceDialog
      workspaceName={workspaceToDelete}
      open={workspaceToDelete !== null}
      onClose={() => setWorkspaceToDelete(null)}
      onConfirm={confirmDeleteWorkspace}
      onArchiveInstead={setWorkspaceToArchive}
      archived={Boolean(workspaces.find((w) => w.branchName === workspaceToDelete)?.archivedAt)}
      loading={deleteWsLoading !== null}
    />

    <ArchiveWorkspaceDialog
      workspaceName={workspaceToArchive}
      open={workspaceToArchive !== null}
      onClose={() => setWorkspaceToArchive(null)}
      onArchived={handleArchived}
    />
  </>;

  return { askToDelete: setWorkspaceToDelete, askToArchive: setWorkspaceToArchive, restore: handleUnarchiveWorkspace, deleteWsLoading, dialogs };
}
