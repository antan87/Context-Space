/** A change an agent wants to make to the plan, which the app makes once the person says yes: what it says, and the answer to it. */

import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { AskFirstKind, RoadHeld, RoadsView } from '../../../../src/shared/roads.js';
import { apiFetch } from '../../lib/api/client.js';
import { roadsKey } from '../../lib/requests/roadsKey.js';
import { planFileKey } from './planFile.js';
import { whoName } from './planView.js';

const steps = (n: number) => (n === 1 ? 'a step' : `${n} steps`);
const DOES: Record<AskFirstKind, { what: (n: number) => string; verb: string; no: (it: string) => string }> = {
  dropped: { what: (n) => `drop ${steps(n)}`, verb: 'drop', no: (it) => `No, keep ${it}` },
  rewritten: { what: (n) => (n === 1 ? 'change what a step is about' : `change what ${n} steps are about`), verb: 'change', no: (it) => `No, leave ${it}` },
  moved: { what: (n) => `move ${steps(n)} to another goal`, verb: 'move', no: (it) => `No, leave ${it}` },
  added: { what: (n) => `add ${steps(n)}`, verb: 'add', no: (it) => `No, leave ${it} out` },
};
export const HELD_KINDS = Object.keys(DOES) as AskFirstKind[];
export const askedAbout = (held: RoadHeld, kind: AskFirstKind) => held.asks.filter((ask) => ask.kind === kind);

/** What one of the changes does, for a list that has more than one kind. */
export const heldVerb = (kind: AskFirstKind) => capital(DOES[kind].verb);
export const alsoText = ({ also }: RoadHeld) => (!also ? '' : also === 1 ? '1 other change belongs to it and is made with it.' : `${also} other changes belong to it and are made with it.`);

/** Whether a whole goal goes: its steps go with it, and are not counted one by one. */
export const dropsGoal = (held: RoadHeld) => held.asks.some((ask) => ask.kind === 'dropped' && ask.id === held.goal);

export function heldTitle(held: RoadHeld): string {
  const parts = HELD_KINDS.flatMap((kind) => {
    const n = askedAbout(held, kind).length;
    return n ? [kind === 'dropped' && dropsGoal(held) ? 'drop a goal' : DOES[kind].what(n)] : [];
  });
  return `${whoName(held.by)} wants to ${parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}` : parts[0]}`;
}

/** The same as a short question. `title` makes a step's words fit. */
export function heldQuestion(held: RoadHeld, title: (text: string) => string): string {
  if (dropsGoal(held)) return 'Drop this goal?';
  const [first] = held.asks;
  if (held.asks.length === 1) return `${capital(DOES[first!.kind].verb)} “${title(first!.title)}”?`;
  return held.asks.every((ask) => ask.kind === first!.kind) ? `${capital(DOES[first!.kind].verb)} ${held.asks.length} steps?` : `Make ${held.asks.length} changes to the plan?`;
}
const capital = (text: string) => text[0]!.toUpperCase() + text.slice(1);

/** What the two buttons say: what happens, not only yes and no. */
export function heldAnswers(held: RoadHeld): { yes: string; no: string } {
  const [first] = held.asks;
  if (!held.asks.every((ask) => ask.kind === first!.kind)) return { yes: 'Yes, do it', no: 'No, leave it' };
  const it = held.asks.length === 1 || dropsGoal(held) ? 'it' : 'them';
  return { yes: `Yes, ${DOES[first!.kind].verb} ${it}`, no: DOES[first!.kind].no(it) };
}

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
