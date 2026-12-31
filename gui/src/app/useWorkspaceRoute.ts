import { useEffect } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { KNOWLEDGE_FILE } from '../lib/brand.js';
import { knowledgeRedirect, parseSection } from '../features/workspace-shell/destinations.js';
import { documentRequests } from '../features/workspace-shell/openRequests.js';
import { parseWorkspacePath } from '../lib/places/chatRoute.js';

/** The workspace and the section the address names. */
export function useWorkspaceRoute() {
  const navigate = useNavigate();
  const location = useLocation();
  const workspace = parseWorkspacePath(location.pathname);

  // Saved links name the workspace before the "#", so it becomes the address once, at the start.
  useEffect(() => {
    const linked = new URLSearchParams(window.location.search).get('workspaceId');
    if (linked) navigate(`/workspaces/${encodeURIComponent(linked)}`);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The old Knowledge address opens the Board with Knowledge in its reader: the same request a link to the knowledge file
  // makes. The address is replaced, so Back does not return to a screen that no longer exists.
  useEffect(() => {
    const toKnowledge = knowledgeRedirect(location.pathname);
    if (!toKnowledge) return;
    documentRequests.open(toKnowledge.workspaceId, { name: KNOWLEDGE_FILE });
    navigate(toKnowledge.to, { replace: true });
  }, [location.pathname, navigate]);

  return { activeWsId: workspace?.workspace ?? null, subTab: parseSection(workspace?.section) };
}
