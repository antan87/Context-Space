import { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { KNOWLEDGE_FILE } from '../brand.js';
import { knowledgeRedirect, parseSection, type WorkspaceSection } from '../features/workspace-shell/destinations.js';
import { documentRequests } from '../features/workspace-shell/openRequests.js';

/** The workspace and the section the address names. */
export function useWorkspaceRoute() {
  const navigate = useNavigate();
  const location = useLocation();
  const [activeWsId, setActiveWsId] = useState<string | null>(null);
  const [subTab, setSubTab] = useState<WorkspaceSection>('chat');

  // VS Code and saved links name the workspace before the "#", so it becomes the address once, at the start.
  useEffect(() => {
    const linked = new URLSearchParams(window.location.search).get('workspaceId');
    if (linked) navigate(`/workspaces/${encodeURIComponent(linked)}`);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Keep workspace selection (and its data-loading effects) in sync with the
  // route. Clearing the selection off-route matters: the services/log polling
  // intervals below are keyed on activeWsId and would otherwise keep firing
  // forever while the user sits on Settings or the Dashboard.
  useEffect(() => {
    const p = location.pathname;
    if (p.startsWith('/workspaces')) {
      const parts = p.split('/').filter(Boolean); // ['workspaces', id?, tab?]
      // Choosing which chat a route opens is the chat slot's job: it tells a user's own navigation from a stale one
      // and does not reopen a chat that was closed. Revealing it here as well would undo both.
      setActiveWsId(parts[1] ? decodeURIComponent(parts[1]) : null);
      // One list of sections, shared with the workspace navigation: no section opens the chat.
      setSubTab(parseSection(parts[2]));
    } else {
      setActiveWsId(null);
    }
  }, [location.pathname]);

  // The old Knowledge address opens the Board with Knowledge in its reader: the same request a link to the knowledge file
  // makes. The address is replaced, so Back does not return to a screen that no longer exists.
  useEffect(() => {
    const toKnowledge = knowledgeRedirect(location.pathname);
    if (!toKnowledge) return;
    documentRequests.open(toKnowledge.workspaceId, { name: KNOWLEDGE_FILE });
    navigate(toKnowledge.to, { replace: true });
  }, [location.pathname, navigate]);

  return { activeWsId, setActiveWsId, subTab };
}
