/** Reading the Board's roads and answering a surprise. */

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { AskFirstKind, RoadsView } from '../../../../../src/shared/roads.js';
import { apiFetch } from '../../../lib/api/client.js';
import { planFileKey } from '../../plan/planFile.js';
import { moveMs } from '../canvasView.js';
import { roadsKey } from '../../../lib/requests/roadsKey.js';

const address = (workspace: string) => `/api/workspace/${encodeURIComponent(workspace)}/roads`;
/** How long a bend takes to become the straight road again. */
export const STRAIGHTEN_MS = 420;

/** Null for a plan without a history (a plan in a file): the Board shows its cards then. */
export function useRoads(workspace: string, { active, connected }: { active: boolean; connected: boolean }) {
  return useQuery({
    queryKey: roadsKey(workspace),
    queryFn: async ({ signal }) => {
      const answer = await apiFetch<{ roads: RoadsView | null }>(address(workspace), { signal });
      return Array.isArray(answer?.roads?.goals) ? answer.roads : null;
    },
    enabled: active,
    staleTime: 5000,
    // The live feed says when the plan changed; without it the roads ask.
    refetchInterval: (query) => (!connected && query.state.data ? 30_000 : false),
    retry: 1,
  });
}

export type RoadsAnswer = { say: 'known' | 'unknown' | 'back'; dbId: string; ids: string[] };

/** What agents have to ask about first. The switch shows the choice while it is saved, and one is saved after the other: the last one stands. */
export function useAskFirst(workspace: string) {
  const queryClient = useQueryClient();
  return useMutation({
    scope: { id: `ask-first:${workspace}` },
    mutationFn: (choice: { dbId: string; kinds: AskFirstKind[] }) => apiFetch<{ roads: RoadsView }>(`${address(workspace)}/ask-first`, { method: 'POST', body: JSON.stringify(choice) }),
    onSuccess: ({ roads }) => { queryClient.setQueryData(roadsKey(workspace), roads); },
    onError: () => { void queryClient.invalidateQueries({ queryKey: roadsKey(workspace) }); },
  });
}

export function useAnswerRoads(workspace: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (answer: RoadsAnswer) => {
      const body = { dbId: answer.dbId, ...(answer.say === 'back' ? { id: answer.ids[0] } : { ids: answer.ids }) };
      // The road straightens while the answer is saved, so the new roads are shown when it has.
      const [saved] = await Promise.all([
        apiFetch<{ roads: RoadsView }>(`${address(workspace)}/${answer.say}`, { method: 'POST', body: JSON.stringify(body) }),
        new Promise((resolve) => { setTimeout(resolve, answer.say === 'unknown' ? 0 : moveMs(STRAIGHTEN_MS)); }),
      ]);
      return saved.roads;
    },
    onSuccess: (roads, answer) => {
      queryClient.setQueryData(roadsKey(workspace), roads);
      if (answer.say === 'back') void queryClient.invalidateQueries({ queryKey: planFileKey(workspace) });
    },
    // Refused because the plan moved on: the roads show where it is now.
    onError: () => { void queryClient.invalidateQueries({ queryKey: roadsKey(workspace) }); },
  });
}
