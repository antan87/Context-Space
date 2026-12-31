import { useEffect, useEffectEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { floatingChatStore } from '../../lib/places/floatingChatStore.js';
import { browserPath, dockNavigationState } from '../../lib/places/chatRoute.js';
import type { Feature } from '../../types.js';
import { workspaceSwitchPath, type WorkspacePlaces } from './workspacePlaces.js';
import { resolveWorkspaceShortcut } from './sessionShortcuts.js';

/**
 * Registers the global keys for moving between open workspace sessions (see `sessionShortcuts.ts`). The sidebar's
 * marker moving to the session is the confirmation, so nothing else is shown.
 */
export function useWorkspaceShortcuts(workspaces: readonly Feature[], places: WorkspacePlaces) {
  const navigate = useNavigate();

  const handleKeyDown = useEffectEvent((event: KeyboardEvent) => {
    // One step for one press: a held key must not run through every session, or add a history entry for each, and a
    // key that belongs to an input method is not ours.
    if (event.repeat || event.isComposing) return;
    const { openTabs, activeTab } = floatingChatStore.getState();
    const pathname = browserPath();
    const resolved = resolveWorkspaceShortcut({
      event,
      openTabs,
      activeTab,
      // The address as it is now, not as the page last rendered it: a key pressed straight after another must see where
      // the first one went.
      pathname,
    });

    if (resolved) {
      event.preventDefault();
      event.stopPropagation();
      const branchName = resolved.targetBranch;
      const workspace = workspaces.find((entry) => entry.branchName === branchName || entry.id === branchName);
      if (!workspace?.archivedAt) floatingChatStore.reveal(branchName);
      navigate(workspaceSwitchPath(workspace ?? { branchName }, pathname, places), { state: dockNavigationState() });
    }
  });

  useEffect(() => {
    const keydown = (event: KeyboardEvent) => handleKeyDown(event);
    window.addEventListener('keydown', keydown);
    return () => window.removeEventListener('keydown', keydown);
  }, []);
}
