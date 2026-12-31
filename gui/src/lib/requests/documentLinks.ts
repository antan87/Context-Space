import { apiFetch } from '../api/client.js';
import { API_BASE } from '../apiBase.js';

/** Where the app serves a file of the workspace from, as the documents panel and Board reader read it. */
export const documentFileUrl = (workspaceId: string, path: string, repo?: string) =>
  `${API_BASE}/api/workspace/${encodeURIComponent(workspaceId)}/documents/file?name=${encodeURIComponent(path)}${repo ? `&repo=${encodeURIComponent(repo)}` : ''}`;

export interface DocumentViewLinkResult {
  token: string;
  url: string;
  scope: string;
}

/** Requests a read-only scoped view token and URL (/view/<token>/<path>) from the backend. */
export async function requestDocumentViewLink(
  workspaceId: string,
  name: string,
  signal?: AbortSignal,
  repo?: string,
  locked?: boolean,
): Promise<DocumentViewLinkResult> {
  return apiFetch<DocumentViewLinkResult>(
    `/api/workspace/${encodeURIComponent(workspaceId)}/documents/view-link`,
    {
      method: 'POST',
      body: JSON.stringify({ name, ...(repo ? { repo } : {}), ...(locked ? { locked } : {}) }),
      signal,
    },
  );
}
