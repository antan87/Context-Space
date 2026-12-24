import { useState } from 'react';

/**
 * Whether the agent picker shows a box for the question. It does as soon as there is one, and then keeps it while the
 * picker is open, so emptying the box does not take it away from under the person.
 */
export function useWaitingQuestion(session: string | null, active: boolean, hasQuestion: boolean): boolean {
  const [kept, setKept] = useState<string | null>(null);
  if (session && hasQuestion && kept !== session) setKept(session);
  else if (kept !== null && (!session || (!active && !hasQuestion))) setKept(null);
  return hasQuestion || (session !== null && kept === session);
}
