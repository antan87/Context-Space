import type { QueryClient } from '@tanstack/react-query';
import { apiFetch } from '../../lib/api/client.js';
import { watchWorkspaceCreationCompletion } from '../../lib/api/useCreationStream.js';
import { documentCatalogKey } from '../documents/documentsCatalog.js';
import { StartArtifactsStore, uploadStartFile, type StartArtifact } from './startArtifacts.js';

async function addNote(workspaceId: string, content: string) {
  const base = `/api/workspace/${encodeURIComponent(workspaceId)}/work`;
  const { guidance } = await apiFetch<{ guidance: { revision: number } }>(base);
  await apiFetch(`${base}/documents`, {
    method: 'POST',
    body: JSON.stringify({
      revision: guidance.revision, title: 'Artifacts to start from', role: 'reference', status: 'approved',
      summary: 'Files and links the owner added when creating this workspace. Read them before you start.', content,
    }),
  });
}

export const startArtifactsStore = new StartArtifactsStore({ upload: uploadStartFile, addNote });

/** Adds the artifacts once the workspace exists, also when the person has left the New workspace page. */
export function addArtifactsWhenCreated(jobId: string, artifacts: readonly StartArtifact[], queryClient: QueryClient) {
  watchWorkspaceCreationCompletion(jobId, queryClient, (status, workspaceId) => {
    if (status === 'failed') return;
    const id = workspaceId ?? jobId;
    void startArtifactsStore.add(id, artifacts).then(() => queryClient.invalidateQueries({ queryKey: documentCatalogKey(id) }));
  });
}
