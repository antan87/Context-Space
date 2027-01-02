/** The answer to a change an agent wants to make to the plan. What it says is in src/shared/held-change.ts. */

import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { RoadsView } from '../../../../src/shared/roads.js';
import { apiFetch } from '../../lib/api/client.js';
import { roadsKey } from '../../lib/requests/roadsKey.js';
import { planFileKey } from './planFile.js';

export { HELD_KINDS, alsoText, askedAbout, dropsGoal, heldAnswers, heldQuestion, heldTitle, heldVerb } from '../../../../src/shared/held-change.js';

export function useAnswerHeld(workspace: string) {
  const queryClient = useQueryClient();
  const again = () => {
    void queryClient.invalidateQueries({ queryKey: planFileKey(workspace) });
    void queryClient.invalidateQueries({ queryKey: ['needs-you'] });
  };
  return useMutation({
    mutationFn: (answer: { dbId: string; id: string; yes: boolean }) =>
      apiFetch<{ roads: RoadsView }>(`/api/workspace/${encodeURIComponent(workspace)}/roads/answer`, { method: 'POST', body: JSON.stringify(answer) }),
    onSuccess: ({ roads }) => { queryClient.setQueryData(roadsKey(workspace), roads); again(); },
    // Refused because the plan has changed: the question is gone, and the roads show where the plan is now.
    onError: () => { void queryClient.invalidateQueries({ queryKey: roadsKey(workspace) }); again(); },
  });
}
