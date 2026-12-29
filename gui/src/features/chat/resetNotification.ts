import { useEffect, useRef } from 'react';
import type { ConversationLimitResume, RoomParticipantSnapshot } from '../../../../src/agent/conversation-types.js';

/** Told outside the window too when the browser or desktop allows it; the line in the chat says it either way. */
function notify(text: string) {
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
  try {
    new Notification('ContextSpace', { body: text });
  } catch {
    // Some browsers only allow this from a service worker.
  }
}

export const resetWords = (plan: ConversationLimitResume | undefined, name: string) => {
  const limit = plan?.limit?.toLowerCase() ?? 'usage limit';
  return plan?.state === 'reset' ? `${name}'s ${limit} has reset.`
    : plan?.state === 'missed' ? `${name}'s ${limit} has reset, but the chat could not continue by itself.` : '';
};
export const planName = (plan: ConversationLimitResume | undefined, participants: readonly RoomParticipantSnapshot[]) =>
  participants.find((each) => each.id === plan?.participantId)?.alias ?? 'The agent';

/** Tells outside the window that a limit has reset. Apart from the line that says it, which can be put away. */
export function useResetNotification(plan: ConversationLimitResume | undefined, participants: readonly RoomParticipantSnapshot[]) {
  const before = useRef(plan?.state);
  const told = resetWords(plan, planName(plan, participants));
  useEffect(() => {
    if (before.current === 'waiting' && told) notify(told);
    before.current = plan?.state;
  }, [plan?.state, told]);
}
