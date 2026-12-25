import type { QueryClient } from '@tanstack/react-query';
import { apiFetch } from '../../lib/api/client.js';
import { watchWorkspaceCreationCompletion } from '../../lib/api/useCreationStream.js';
import { documentCatalogKey } from '../documents/documentsCatalog.js';
import { browserKeep } from './startArtifactsKeep.js';
import { StartArtifactsStore, uploadStartFile, type StartArtifact } from './startArtifacts.js';

async function addNote(workspaceId: string, id: string, content: string) {
  const base = `/api/workspace/${encodeURIComponent(workspaceId)}/work`;
  const { guidance } = await apiFetch<{ guidance: { revision: number } }>(base);
  await apiFetch(`${base}/documents`, {
    method: 'POST',
    body: JSON.stringify({
      id, revision: guidance.revision, title: 'Artifacts to start from', role: 'reference', status: 'approved',
      summary: 'Files and links the owner added when creating this workspace. Read them before you start.', content,
    }),
  });
}

export const startArtifactsStore = new StartArtifactsStore({ upload: uploadStartFile, addNote }, browserKeep());

const WATCH_AGAIN_MS = 3000;
const MOST_WATCHES = 5;

/** Adds the artifacts once the workspace exists, also when the person has left the New workspace page. */
export function addArtifactsWhenCreated(jobId: string, artifacts: readonly StartArtifact[], queryClient: QueryClient) {
  startArtifactsStore.expect(jobId, artifacts);
  addWhenCreated(jobId, artifacts, queryClient);
}

/** Goes on with the artifacts that were not added yet when the page was reloaded. */
export async function resumeStartArtifacts(queryClient: QueryClient) {
  for (const { workspaceId, creating, running, items } of await startArtifactsStore.restore()) {
    if (creating) addWhenCreated(workspaceId, items.map((item) => item.artifact), queryClient);
    else if (running) void startArtifactsStore.resume(workspaceId).then(() => refreshDocuments(workspaceId, queryClient));
  }
}

const refreshDocuments = (workspaceId: string, queryClient: QueryClient) => queryClient.invalidateQueries({ queryKey: documentCatalogKey(workspaceId) });

function addWhenCreated(jobId: string, artifacts: readonly StartArtifact[], queryClient: QueryClient) {
  const watch = (times: number) => watchWorkspaceCreationCompletion(jobId, queryClient, (status, workspaceId = jobId) => {
    // The connection was lost, so the workspace may still be on its way. After the last look a failure says why.
    if (status === 'unknown' && times < MOST_WATCHES) {
      setTimeout(() => watch(times + 1), WATCH_AGAIN_MS);
      return;
    }
    if (status === 'failed' || workspaceId !== jobId) startArtifactsStore.drop(jobId);
    if (status === 'failed') return;
    void startArtifactsStore.add(workspaceId, artifacts).then(() => refreshDocuments(workspaceId, queryClient));
  });
  watch(1);
}
