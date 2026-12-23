/**
 * What the person answers to an agent that waits: a permission, a question, or a page to sign in on. A request that is
 * no longer waiting, or whose chat is closed (`room` is then undefined), is refused.
 */
import { formatQuestionAnswer, validateQuestionAnswer } from './describe-question.js';
import { editingModeId } from './conversation-room-relay.js';
import { agentAccess } from './conversation-types.js';
import type { ConversationPermission, ConversationQuestion, ConversationSignIn } from './conversation-types.js';
import { ConversationError, findOwnedEntry } from './conversation-room.js';
import type { ConversationRoom } from './conversation-room.js';
import type { AgentSettings } from './agent-settings.js';

/** With `letEdit`, allowing this edit also lets the agent edit without asking from its next answer on: both happen, or neither. */
export function answerPermission(
  cwd: string,
  room: ConversationRoom | undefined,
  requestId: string,
  decision: 'allow' | 'deny',
  letEdit: boolean,
  settings: AgentSettings,
): void {
  const match = room
    ? findOwnedEntry(room, (entry): entry is ConversationPermission =>
      entry.kind === 'permission' && entry.requestId === requestId && entry.status === 'waiting')
    : undefined;
  const participant = match?.participant;
  const statusOk = participant && (participant.status === 'working' || (Boolean(match.entry.childSessionId) && participant.status === 'ready'));
  if (!room || !participant || !statusOk || !participant.adapter || !match) {
    throw new ConversationError('This permission request is no longer waiting for an answer.', 409);
  }
  if (decision === 'allow' && match.entry.unknown) {
    throw new ConversationError('This permission request does not describe what would be allowed.', 409);
  }
  // Only for an edit that can be allowed, by an agent that asks first and has no other mode waiting.
  const edits = letEdit && decision === 'allow' && match.entry.operation === 'edit' && match.entry.allowOnce
    && agentAccess(participant.mode) === 'asks' && !participant.nextMode
    ? editingModeId(participant.agent, participant.mode?.options)
    : undefined;
  if (letEdit && !edits) {
    throw new ConversationError(`This request can't also let ${participant.alias} edit from now on. Nothing was changed.`, 409);
  }
  const result = participant.adapter.respondToApproval(requestId, decision);
  if (!result) throw new ConversationError('This permission request is no longer waiting for an answer.', 409);
  Object.assign(match.entry, result);
  // A failed change leaves its notice in the chat.
  if (edits && result.status === 'allowed') void settings.changeMode(cwd, room, edits, participant.id).catch(() => undefined);
}

export function answerQuestion(
  room: ConversationRoom | undefined,
  requestId: string,
  decision: 'accept' | 'decline',
  content?: unknown,
): void {
  const match = room
    ? findOwnedEntry(room, (candidate): candidate is ConversationQuestion =>
      candidate.kind === 'question' && candidate.requestId === requestId && candidate.status === 'waiting')
    : undefined;
  const participant = match?.participant;
  const statusOk = participant && (participant.status === 'working' || (Boolean(match.entry.childSessionId) && participant.status === 'ready'));
  if (!room || !participant || !statusOk || !participant.adapter || !match) {
    throw new ConversationError('This question is no longer waiting for an answer.', 409);
  }
  if (decision === 'decline') {
    if (!participant.adapter.respondToQuestion(requestId, { action: 'decline' })) {
      throw new ConversationError('This question is no longer waiting for an answer.', 409);
    }
    match.entry.status = 'skipped';
    return;
  }
  const validated = validateQuestionAnswer(match.entry, content);
  if (!validated.ok) throw new ConversationError(validated.error, 400, validated.field);
  if (!participant.adapter.respondToQuestion(requestId, { action: 'accept', content: validated.content })) {
    throw new ConversationError('This question is no longer waiting for an answer.', 409);
  }
  match.entry.status = 'answered';
  match.entry.answer = formatQuestionAnswer(match.entry, validated.content);
}

export function answerSignIn(room: ConversationRoom | undefined, requestId: string, decision: 'accept' | 'decline'): void {
  const match = room
    ? findOwnedEntry(room, (candidate): candidate is ConversationSignIn =>
      candidate.kind === 'sign-in' && candidate.requestId === requestId && candidate.status === 'waiting')
    : undefined;
  const participant = match?.participant;
  if (!room || !participant || participant.status === 'ended' || !participant.adapter || !match
    || !participant.adapter.respondToSignIn(requestId, decision)) {
    throw new ConversationError('This sign-in is no longer waiting.', 409);
  }
  match.entry.status = decision === 'accept' ? 'opened' : 'cancelled';
  if (decision === 'decline') delete match.entry.url;
}
